
const {
    app,
    BrowserWindow,
    ipcMain,
    Tray,
    Menu,
    safeStorage,
    session
} = require("electron");

const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { io } = require("socket.io-client");
const QRCode = require("qrcode");

const {
    scheduleShutdown,
    scheduleRestart,
    cancelPowerAction,
    sleepPC,
    hibernatePC
} = require("./powerManager");

// ==========================================
// APPLICATION VARIABLES
// ==========================================

let mainWindow = null;
let tray = null;
let isQuitting = false;

let heartbeatTimer = null;
let heartbeatInProgress = false;

let socketHeartbeatTimer = null;
let deviceSocket = null;
let socketConnectionPromise = null;

let deviceStatus = "disconnected";
let activePairingSession = null;

// ==========================================
// APPLICATION CONFIGURATION
// ==========================================

const stateFile = path.join(
    app.getPath("userData"),
    "power-state.json"
);

const deviceConfigFile = path.join(
    app.getPath("userData"),
    "device-config.json"
);

const DEFAULT_BACKEND_URL = "http://localhost:5000";

const HEARTBEAT_INTERVAL = 30 * 1000;

// ==========================================
// SCHEDULE MANAGEMENT
// ==========================================

function readSchedule() {
    try {
        if (!fs.existsSync(stateFile)) {
            return null;
        }

        const state = JSON.parse(
            fs.readFileSync(stateFile, "utf8")
        );

        if (state.executeAt <= Date.now()) {
            fs.unlinkSync(stateFile);
            return null;
        }

        return state;

    } catch (error) {
        console.error(
            "Could not read schedule:",
            error.message
        );

        return null;
    }
}

function saveSchedule(action, seconds) {
    const now = Date.now();

    const state = {
        action,
        scheduledAt: now,
        executeAt: now + seconds * 1000
    };

    fs.writeFileSync(
        stateFile,
        JSON.stringify(state, null, 2)
    );

    return state;
}

function clearSchedule() {
    if (fs.existsSync(stateFile)) {
        fs.unlinkSync(stateFile);
    }
}

// ==========================================
// DEVICE CREDENTIAL STORAGE
// ==========================================

function saveDeviceConfig(backendUrl, deviceToken) {
    if (!safeStorage.isEncryptionAvailable()) {
        throw new Error(
            "Secure storage is unavailable on this computer."
        );
    }

    const encryptedToken = safeStorage.encryptString(
        deviceToken
    );

    fs.writeFileSync(
        deviceConfigFile,
        JSON.stringify({
            backendUrl,
            encryptedToken: encryptedToken.toString("base64")
        }),
        { mode: 0o600 }
    );
}

function readDeviceConfig() {
    try {
        if (!fs.existsSync(deviceConfigFile)) {
            return null;
        }

        if (!safeStorage.isEncryptionAvailable()) {
            throw new Error(
                "Secure storage is unavailable."
            );
        }

        const config = JSON.parse(
            fs.readFileSync(deviceConfigFile, "utf8")
        );

        if (
            typeof config.backendUrl !== "string" ||
            typeof config.encryptedToken !== "string"
        ) {
            throw new Error(
                "Invalid device configuration."
            );
        }

        const encryptedBuffer = Buffer.from(
            config.encryptedToken,
            "base64"
        );

        const deviceToken = safeStorage.decryptString(
            encryptedBuffer
        );

        return {
            backendUrl: config.backendUrl,
            deviceToken
        };

    } catch (error) {
        console.error(
            "Could not read device config:",
            error.message
        );

        return null;
    }
}

// ==========================================
// DEVICE STATUS MANAGEMENT
// ==========================================

function updateDeviceStatus(status) {
    deviceStatus = status;

    if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        !mainWindow.webContents.isDestroyed()
    ) {
        mainWindow.webContents.send(
            "device:status",
            status
        );
    }
}

// ==========================================
// REST HEARTBEAT SYSTEM
// ==========================================

async function sendHeartbeat() {
    if (heartbeatInProgress) {
        return false;
    }

    const config = readDeviceConfig();

    if (!config) {
        updateDeviceStatus("disconnected");
        return false;
    }

    heartbeatInProgress = true;

    try {
        const response = await fetch(
            `${config.backendUrl}/api/devices/heartbeat`,
            {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${config.deviceToken}`
                },
                signal: AbortSignal.timeout(10000)
            }
        );

        if (!response.ok) {
            throw new Error(
                `Heartbeat failed with HTTP ${response.status}`
            );
        }

        const result = await response.json();

        if (!result.success) {
            throw new Error(
                result.message || "Heartbeat rejected."
            );
        }

        console.log(
            "PowerPilot REST heartbeat successful."
        );

        return true;

    } catch (error) {
        console.error(
            "REST heartbeat error:",
            error.message
        );

        if (!deviceSocket?.connected) {
            updateDeviceStatus("offline");
        }

        return false;

    } finally {
        heartbeatInProgress = false;
    }
}

function startHeartbeat() {
    stopHeartbeat();

    sendHeartbeat();

    heartbeatTimer = setInterval(
        sendHeartbeat,
        HEARTBEAT_INTERVAL
    );

    console.log(
        "Automatic REST heartbeat started."
    );
}

function stopHeartbeat() {
    if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }
}

// ==========================================
// SOCKET.IO HEARTBEAT
// ==========================================

function startSocketHeartbeat() {
    stopSocketHeartbeat();

    socketHeartbeatTimer = setInterval(() => {
        if (!deviceSocket?.connected) {
            return;
        }

        deviceSocket.emit(
            "device:heartbeat",
            (response) => {
                if (response?.success) {
                    console.log(
                        "Socket.IO heartbeat successful."
                    );
                } else {
                    console.error(
                        "Socket.IO heartbeat failed:",
                        response?.message
                    );
                }
            }
        );

    }, HEARTBEAT_INTERVAL);
}

function stopSocketHeartbeat() {
    if (socketHeartbeatTimer) {
        clearInterval(socketHeartbeatTimer);
        socketHeartbeatTimer = null;
    }
}

// ==========================================
// DEVICE CONNECTION VALIDATION
// ==========================================

function validateDeviceConnection(backendUrl, deviceToken) {
    if (
        typeof backendUrl !== "string" ||
        typeof deviceToken !== "string"
    ) {
        throw new Error(
            "Invalid connection details."
        );
    }

    const normalizedUrl = backendUrl.trim().replace(/\/+$/, "");
    const token = deviceToken.trim();

    if (!normalizedUrl) {
        throw new Error("Backend URL is required.");
    }

    const parsedUrl = new URL(normalizedUrl);

    const isLocalhost = [
        "localhost",
        "127.0.0.1",
        "[::1]"
    ].includes(parsedUrl.hostname);

    if (
        parsedUrl.protocol !== "https:" &&
        !(parsedUrl.protocol === "http:" && isLocalhost)
    ) {
        throw new Error(
            "Use HTTPS for remote servers. HTTP is allowed only for localhost."
        );
    }

    if (
        parsedUrl.username ||
        parsedUrl.password ||
        parsedUrl.search ||
        parsedUrl.hash
    ) {
        throw new Error(
            "Backend URL must not contain credentials, query parameters, or fragments."
        );
    }

    if (!/^[a-f0-9]{128}$/i.test(token)) {
        throw new Error(
            "Invalid device token. Please enter the token returned by pairing."
        );
    }

    return {
        backendUrl: normalizedUrl,
        deviceToken: token
    };
}

// ==========================================
// REMOTE POWER COMMAND EXECUTION
// ==========================================

const processedRemoteCommands = new Set();

async function executeRemotePowerCommand(
    command,
    acknowledge
) {
    if (typeof acknowledge !== "function") {
        return;
    }

    try {
        if (
            !command ||
            typeof command.commandId !== "string" ||
            typeof command.action !== "string"
        ) {
            throw new Error("Invalid remote command.");
        }

        const expiresAt = Date.parse(command.expiresAt || "");
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 2 * 60 * 1000) {
            throw new Error("This remote command has expired. Please send it again.");
        }

        if (processedRemoteCommands.has(command.commandId)) {
            throw new Error("This command was already processed.");
        }
        processedRemoteCommands.add(command.commandId);
        if (processedRemoteCommands.size > 500) {
            const oldest = processedRemoteCommands.values().next().value;
            processedRemoteCommands.delete(oldest);
        }

        let result;

        switch (command.action) {
            case "shutdown": {
                const minutes = Number(command.minutes);

                if (
                    !Number.isInteger(minutes) ||
                    minutes < 1 ||
                    minutes > 10080
                ) {
                    throw new Error(
                        "Invalid shutdown duration."
                    );
                }

                result = await scheduleShutdown(minutes);

                saveSchedule(
                    "shutdown",
                    result.seconds
                );

                break;
            }

            case "restart": {
                const minutes = Number(command.minutes);

                if (
                    !Number.isInteger(minutes) ||
                    minutes < 1 ||
                    minutes > 10080
                ) {
                    throw new Error(
                        "Invalid restart duration."
                    );
                }

                result = await scheduleRestart(minutes);

                saveSchedule(
                    "restart",
                    result.seconds
                );

                break;
            }

            case "sleep": {
                result = await sleepPC();
                clearSchedule();
                break;
            }

            case "hibernate": {
                result = await hibernatePC();
                clearSchedule();
                break;
            }

            case "cancel": {
                result = await cancelPowerAction();
                clearSchedule();
                break;
            }

            default:
                throw new Error(
                    "Unsupported power action."
                );
        }

        console.log(
            `Remote command executed: ${command.action}`
        );

        acknowledge({
            success: true,
            commandId: command.commandId,
            action: command.action,
            message: result.message
        });

    } catch (error) {
        console.error(
            "Remote power command failed:",
            error.message
        );

        acknowledge({
            success: false,
            commandId: command?.commandId,
            message: error.message
        });
    }
}

// ==========================================
// SOCKET.IO DEVICE CONNECTION
// ==========================================

function connectDeviceSocket() {
    const config = readDeviceConfig();

    if (!config) {
        return Promise.reject(
            new Error("Device configuration not found.")
        );
    }

    if (deviceSocket?.connected) {
        return Promise.resolve(true);
    }

    if (socketConnectionPromise) {
        return socketConnectionPromise;
    }

    socketConnectionPromise = new Promise(
        (resolve, reject) => {
            let settled = false;

            const socket = io(config.backendUrl, {
                auth: {
                    deviceToken: config.deviceToken
                },
                reconnection: true,
                reconnectionAttempts: Infinity,
                reconnectionDelay: 2000,
                reconnectionDelayMax: 10000,
                timeout: 10000
            });

            deviceSocket = socket;

            const connectionTimeout = setTimeout(() => {
                if (!settled) {
                    settled = true;

                    reject(
                        new Error(
                            "Socket connection timed out."
                        )
                    );
                }
            }, 15000);

            socket.on("connect", () => {
                console.log(
                    "PowerPilot Socket.IO connected."
                );

                updateDeviceStatus("online");

                startSocketHeartbeat();

                if (!settled) {
                    settled = true;
                    clearTimeout(connectionTimeout);
                    resolve(true);
                }
            });

            socket.on("connect_error", (error) => {
                console.error(
                    "Socket.IO connection error:",
                    error.message
                );

                if (!socket.connected) {
                    updateDeviceStatus("offline");
                }

                if (!settled) {
                    settled = true;
                    clearTimeout(connectionTimeout);
                    reject(error);
                }
            });

            socket.on("disconnect", (reason) => {
                console.log(
                    "Socket.IO disconnected:",
                    reason
                );

                stopSocketHeartbeat();

                updateDeviceStatus("offline");
            });

            socket.on("device:connected", (data) => {
                console.log(
                    "Device authenticated:",
                    data.deviceName
                );
            });

            socket.on("device:revoked", () => {
                console.error(
                    "Device access has been revoked."
                );

                stopSocketHeartbeat();
                stopHeartbeat();

                socket.disconnect();
                deviceSocket = null;

                updateDeviceStatus("disconnected");
            });

            socket.on(
                "device:power-command",
                async (command, acknowledge) => {
                    await executeRemotePowerCommand(
                        command,
                        acknowledge
                    );
                }
            );
        }
    ).finally(() => {
        socketConnectionPromise = null;
    });

    return socketConnectionPromise;
}

function disconnectDeviceSocket() {
    stopSocketHeartbeat();

    if (deviceSocket) {
        deviceSocket.disconnect();
        deviceSocket = null;
    }

    socketConnectionPromise = null;
}

// ==========================================
// ELECTRON WINDOW
// ==========================================

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100,
        height: 750,
        minWidth: 800,
        minHeight: 600,
        title: "PowerPilot",

        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            nodeIntegration: false,
            contextIsolation: true
        }
    });

    mainWindow.loadFile(
        path.join(__dirname, "index.html")
    );

    mainWindow.on("close", (event) => {
        if (!isQuitting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });
}

function showWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
        return;
    }

    if (mainWindow.isMinimized()) {
        mainWindow.restore();
    }

    mainWindow.show();
    mainWindow.focus();
}

// ==========================================
// SYSTEM TRAY
// ==========================================

function createTray() {
    const iconPath = path.join(
        __dirname,
        "../assets/tray.png"
    );

    if (!fs.existsSync(iconPath)) {
        console.error(
            "Tray icon not found:",
            iconPath
        );

        return;
    }

    tray = new Tray(iconPath);

    tray.setToolTip("PowerPilot");

    const contextMenu = Menu.buildFromTemplate([
        {
            label: "Open PowerPilot",
            click: showWindow
        },
        {
            label: "Cancel Scheduled Action",
            click: async () => {
                try {
                    await cancelPowerAction();
                    clearSchedule();

                    if (
                        mainWindow &&
                        !mainWindow.isDestroyed()
                    ) {
                        mainWindow.webContents.send(
                            "power:schedule-updated",
                            null
                        );
                    }

                } catch (error) {
                    console.error(error.message);
                }
            }
        },
        {
            type: "separator"
        },
        {
            label: "Launch at Windows Startup",
            type: "checkbox",
            checked: app.getLoginItemSettings().openAtLogin,

            click: (menuItem) => {
                app.setLoginItemSettings({
                    openAtLogin: menuItem.checked
                });
            }
        },
        {
            type: "separator"
        },
        {
            label: "Quit PowerPilot",
            click: () => {
                isQuitting = true;
                app.quit();
            }
        }
    ]);

    tray.setContextMenu(contextMenu);

    tray.on("double-click", showWindow);
}

// ==========================================
// POWER ACTION IPC HANDLERS
// ==========================================

ipcMain.handle(
    "power:schedule-shutdown",
    async (event, minutes) => {
        const result = await scheduleShutdown(minutes);

        const state = saveSchedule(
            "shutdown",
            result.seconds
        );

        return {
            ...result,
            ...state
        };
    }
);

ipcMain.handle(
    "power:schedule-restart",
    async (event, minutes) => {
        const result = await scheduleRestart(minutes);

        const state = saveSchedule(
            "restart",
            result.seconds
        );

        return {
            ...result,
            ...state
        };
    }
);

ipcMain.handle(
    "power:cancel-action",
    async () => {
        const result = await cancelPowerAction();

        clearSchedule();

        return result;
    }
);

ipcMain.handle(
    "power:sleep",
    async () => {
        clearSchedule();

        return await sleepPC();
    }
);

ipcMain.handle(
    "power:hibernate",
    async () => {
        clearSchedule();

        return await hibernatePC();
    }
);

ipcMain.handle(
    "power:get-schedule",
    () => {
        return readSchedule();
    }
);

// ==========================================
// DEVICE CONNECTION IPC HANDLERS
// ==========================================

ipcMain.handle(
    "device:start-pairing",
    async (_event, backendUrlValue) => {
        try {
            const backendUrl = String(backendUrlValue || "").trim().replace(/\/+$/, "");
            const parsed = new URL(backendUrl);
            const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);

            if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) {
                throw new Error("Use HTTPS for remote servers. HTTP is allowed only for localhost.");
            }
            if (parsed.username || parsed.password || parsed.search || parsed.hash) {
                throw new Error("Backend URL must not contain credentials or query parameters.");
            }

            const deviceId = crypto.randomUUID();
            const response = await fetch(`${backendUrl}/api/devices/pairing-sessions`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    deviceId,
                    deviceName: os.hostname().slice(0, 80) || "Windows PC",
                    platform: "Windows"
                }),
                signal: AbortSignal.timeout(15000)
            });

            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.success || !result.sessionId || !result.pollSecret) {
                throw new Error(result.message || `Could not start pairing (HTTP ${response.status}).`);
            }

            const qrPayload = JSON.stringify({
                type: "terminus-device-pair",
                backendUrl,
                sessionId: result.sessionId,
                deviceName: os.hostname().slice(0, 80) || "Windows PC"
            });

            const qrDataUrl = await QRCode.toDataURL(qrPayload, {
                errorCorrectionLevel: "M",
                margin: 2,
                width: 300,
                color: { dark: "#0f172a", light: "#ffffff" }
            });

            activePairingSession = {
                backendUrl,
                sessionId: result.sessionId,
                pollSecret: result.pollSecret,
                expiresAt: Date.now() + Number(result.expiresInSeconds || 300) * 1000
            };

            return { success: true, qrDataUrl, expiresInSeconds: Number(result.expiresInSeconds || 300) };
        } catch (error) {
            console.error("Could not start pairing:", error.message);
            return { success: false, message: error.message };
        }
    }
);

ipcMain.handle("device:check-pairing", async () => {
    try {
        const pairing = activePairingSession;
        if (!pairing) return { success: false, status: "idle", message: "No active pairing session." };

        if (Date.now() >= pairing.expiresAt) {
            activePairingSession = null;
            return { success: false, status: "expired", message: "QR code expired. Generate a new one." };
        }

        const response = await fetch(
            `${pairing.backendUrl}/api/devices/pairing-sessions/${encodeURIComponent(pairing.sessionId)}/poll`,
            {
                headers: { "X-Pairing-Secret": pairing.pollSecret },
                signal: AbortSignal.timeout(10000)
            }
        );
        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
            if (response.status === 404) {
                activePairingSession = null;
                return { success: false, status: "expired", message: result.message || "Pairing session expired." };
            }
            throw new Error(result.message || `Pairing check failed (HTTP ${response.status}).`);
        }

        if (result.status === "pending") return { success: true, status: "pending" };
        if (result.status !== "approved" || !result.deviceToken) {
            throw new Error("The server returned an invalid pairing response.");
        }

        if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable on this computer.");

        saveDeviceConfig(pairing.backendUrl, result.deviceToken);
        activePairingSession = null;
        startHeartbeat();
        await connectDeviceSocket();

        return { success: true, status: "connected", message: `Connected successfully: ${result.device?.deviceName || "This PC"}` };
    } catch (error) {
        console.error("Pairing status check failed:", error.message);
        return { success: false, status: "error", message: error.message };
    }
});

ipcMain.handle("device:cancel-pairing", () => {
    activePairingSession = null;
    return { success: true };
});

ipcMain.handle(
    "device:get-status",
    () => {
        return {
            status: deviceStatus
        };
    }
);

// ==========================================
// APPLICATION STARTUP
// ==========================================

app.whenReady().then(() => {
    // The packaged PowerPilot UI is trusted local content; allow its QR scanner camera request.
    session.defaultSession.setPermissionRequestHandler(
        (_webContents, permission, callback) => {
            callback(permission === "media");
        }
    );

    createWindow();
    createTray();

    const config = readDeviceConfig();

    if (config) {
        startHeartbeat();

        connectDeviceSocket().catch((error) => {
            console.error(
                "Initial Socket.IO connection failed:",
                error.message
            );
        });

    } else {
        updateDeviceStatus("disconnected");
    }
});

// ==========================================
// PREVENT MULTIPLE INSTANCES
// ==========================================

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
    app.quit();

} else {
    app.on("second-instance", () => {
        showWindow();
    });
}

// ==========================================
// APPLICATION LIFECYCLE
// ==========================================

app.on("window-all-closed", () => {
    // Keep PowerPilot running in the system tray.
});

app.on("before-quit", () => {
    isQuitting = true;

    stopHeartbeat();
    disconnectDeviceSocket();

    if (tray) {
        tray.destroy();
        tray = null;
    }
});
