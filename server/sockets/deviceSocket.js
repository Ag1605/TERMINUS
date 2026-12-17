
import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import Device from "../models/Device.js";
import User from "../models/User.js";
import { hashDeviceToken } from "../utils/deviceUtils.js";
import AuditLog from "../models/AuditLog.js";

const connectedDevices = new Map();
let activeDeviceNamespace = null;

// Immediately disconnect a desktop after its owner revokes it.
export const revokeConnectedDevice = (deviceId) => {
    const socketId = connectedDevices.get(deviceId);
    if (!socketId || !activeDeviceNamespace) return false;

    const socket = activeDeviceNamespace.sockets.get(socketId);
    connectedDevices.delete(deviceId);

    if (socket) {
        socket.emit("device:revoked", {
            success: true,
            message: "This device has been removed from the account."
        });
        socket.disconnect(true);
    }

    return true;
};
const commandRate = new Map();
const COMMAND_TTL_MS = 30 * 1000;
const COMMAND_RATE_LIMIT = 20;
const COMMAND_RATE_WINDOW_MS = 60 * 1000;

const ALLOWED_ACTIONS = [
    "shutdown",
    "restart",
    "sleep",
    "hibernate",
    "cancel"
];

// ==========================================
// COOKIE TOKEN EXTRACTION
// ==========================================

function getAccessTokenFromCookie(cookieHeader) {
    if (!cookieHeader) {
        return null;
    }

    const cookies = cookieHeader.split(";");

    for (const cookie of cookies) {
        const separatorIndex = cookie.indexOf("=");

        if (separatorIndex === -1) {
            continue;
        }

        const name = cookie.slice(0, separatorIndex).trim();
        const value = cookie.slice(separatorIndex + 1).trim();

        if (name === "accessToken") {
            try {
                return decodeURIComponent(value);
            } catch {
                return null;
            }
        }
    }

    return null;
}

// ==========================================
// SOCKET SERVER
// ==========================================

export const initializeDeviceSocket = (httpServer) => {
    const io = new Server(httpServer, {
        cors: {
            origin: process.env.CLIENT_URL,
            methods: ["GET", "POST"],
            credentials: true
        }
    });

    // ==========================================
    // DEVICE SOCKET NAMESPACE
    // ==========================================

    const deviceNamespace = io.of("/");
    activeDeviceNamespace = deviceNamespace;

    // Authenticate desktop devices using device tokens.
    deviceNamespace.use(async (socket, next) => {
        try {
            const deviceToken = socket.handshake.auth?.deviceToken;

            if (
                typeof deviceToken !== "string" ||
                !/^[a-f0-9]{128}$/i.test(deviceToken)
            ) {
                return next(
                    new Error("Device authentication required.")
                );
            }

            const credentialHash = hashDeviceToken(deviceToken);

            const device = await Device.findOne({
                credentialHash,
                revokedAt: null,
                status: { $ne: "revoked" }
            });

            if (!device) {
                return next(
                    new Error("Invalid or revoked device token.")
                );
            }

            socket.device = device;
            next();

        } catch (error) {
            console.error(
                "Device socket authentication error:",
                error.message
            );

            next(
                new Error("Device authentication failed.")
            );
        }
    });

    deviceNamespace.on("connection", async (socket) => {
        const device = socket.device;
        const deviceId = device.deviceId;

        const previousSocketId = connectedDevices.get(deviceId);

        if (previousSocketId && previousSocketId !== socket.id) {
            const previousSocket =
                deviceNamespace.sockets.get(previousSocketId);

            if (previousSocket) {
                previousSocket.disconnect(true);
            }
        }

        connectedDevices.set(deviceId, socket.id);

        socket.join(`device:${deviceId}`);

        try {
            // Re-check revocation at connection time to avoid accepting a
            // device whose credential was revoked during the handshake.
            const currentDevice = await Device.findOneAndUpdate(
                {
                    _id: device._id,
                    revokedAt: null,
                    status: { $ne: "revoked" }
                },
                {
                    $set: {
                        status: "online",
                        lastSeenAt: new Date()
                    }
                },
                { new: true }
            );

            if (!currentDevice) {
                connectedDevices.delete(deviceId);
                socket.emit("device:revoked", {
                    message: "This device has been revoked."
                });
                socket.disconnect(true);
                return;
            }

            socket.device = currentDevice;

            socket.emit("device:connected", {
                success: true,
                deviceId,
                deviceName: currentDevice.deviceName,
                status: "online"
            });

            console.log(
                `Device connected: ${currentDevice.deviceName}`
            );

        } catch (error) {
            console.error(
                "Device connection update failed:",
                error.message
            );

            socket.disconnect(true);
            return;
        }

        // ==========================================
        // DEVICE HEARTBEAT
        // ==========================================

        socket.on("device:heartbeat", async (acknowledge) => {
            try {
                const currentDevice = await Device.findOne({
                    _id: device._id,
                    revokedAt: null,
                    status: { $ne: "revoked" }
                });

                if (!currentDevice) {
                    socket.emit("device:revoked");
                    socket.disconnect(true);
                    return;
                }

                currentDevice.status = "online";
                currentDevice.lastSeenAt = new Date();

                await currentDevice.save();

                if (typeof acknowledge === "function") {
                    acknowledge({
                        success: true,
                        timestamp: currentDevice.lastSeenAt
                    });
                }

            } catch (error) {
                console.error(
                    "Socket heartbeat error:",
                    error.message
                );

                if (typeof acknowledge === "function") {
                    acknowledge({
                        success: false,
                        message: "Heartbeat failed."
                    });
                }
            }
        });

        // ==========================================
        // COMMAND ACKNOWLEDGEMENT
        // ==========================================

        socket.on("device:command-result", (result) => {
            if (
                !result ||
                typeof result.commandId !== "string"
            ) {
                return;
            }

            deviceNamespace
                .to(`command:${result.commandId}`)
                .emit("command:result", {
                    deviceId,
                    commandId: result.commandId,
                    success: Boolean(result.success),
                    message: String(result.message || "")
                });
        });

        socket.on("disconnect", () => {
            if (connectedDevices.get(deviceId) === socket.id) {
                connectedDevices.delete(deviceId);

                Device.updateOne(
                    {
                        _id: device._id,
                        revokedAt: null
                    },
                    {
                        $set: {
                            status: "offline"
                        }
                    }
                ).catch((error) => {
                    console.error(
                        "Device offline update failed:",
                        error.message
                    );
                });
            }

            console.log(
                `Device socket disconnected: ${device.deviceName}`
            );
        });
    });

    // ==========================================
    // DASHBOARD SOCKET NAMESPACE
    // ==========================================

    const dashboardNamespace = io.of("/dashboard");

    dashboardNamespace.use(async (socket, next) => {
        try {
            const token = getAccessTokenFromCookie(
                socket.handshake.headers.cookie
            );

            if (!token) {
                return next(
                    new Error("User authentication required.")
                );
            }

            const decoded = jwt.verify(
                token,
                process.env.JWT_ACCESS_SECRET
            );

            const user = await User.findById(decoded.userId)
                .select("-passwordHash");

            if (!user) {
                return next(
                    new Error("User not found.")
                );
            }

            socket.user = user;

            next();

        } catch (error) {
            next(
                new Error("Invalid or expired user session.")
            );
        }
    });

    dashboardNamespace.on("connection", (socket) => {
        console.log(
            `Dashboard user connected: ${socket.user._id}`
        );

        // ==========================================
        // REQUEST REMOTE POWER COMMAND
        // ==========================================

        socket.on(
            "dashboard:power-command",
            async (data, acknowledge) => {
                try {
                    if (typeof acknowledge !== "function") {
                        return;
                    }

                    if (
                        !data ||
                        typeof data.deviceId !== "string" ||
                        data.deviceId.length > 100 ||
                        !ALLOWED_ACTIONS.includes(data.action)
                    ) {
                        return acknowledge({
                            success: false,
                            message: "Invalid power command."
                        });
                    }

                    // Per-user command rate limit (process-local; use Redis for multi-instance deployments).
                    const now = Date.now();
                    const rate = commandRate.get(String(socket.user._id)) || { start: now, count: 0 };
                    if (now - rate.start >= COMMAND_RATE_WINDOW_MS) {
                        rate.start = now;
                        rate.count = 0;
                    }
                    rate.count += 1;
                    commandRate.set(String(socket.user._id), rate);
                    if (rate.count > COMMAND_RATE_LIMIT) {
                        return acknowledge({ success: false, message: "Too many commands. Please wait a minute." });
                    }

                    // Verify device ownership.
                    const device = await Device.findOne({
                        deviceId: data.deviceId,
                        ownerId: socket.user._id,
                        revokedAt: null,
                        status: { $ne: "revoked" }
                    });

                    if (!device) {
                        return acknowledge({
                            success: false,
                            message: "Device not found or access denied."
                        });
                    }

                    // Verify device has an active socket.
                    const activeSocketId =
                        connectedDevices.get(device.deviceId);

                    if (!activeSocketId) {
                        return acknowledge({
                            success: false,
                            message: "Device is offline."
                        });
                    }

                    // Validate scheduling duration.
                    if (
                        ["shutdown", "restart"].includes(data.action) &&
                        (
                            !Number.isInteger(data.minutes) ||
                            data.minutes < 1 ||
                            data.minutes > 10080
                        )
                    ) {
                        return acknowledge({
                            success: false,
                            message: "Invalid duration."
                        });
                    }

                    const commandId = crypto.randomUUID();

                    const createdAt = Date.now();
                    const command = {
                        commandId,
                        action: data.action,
                        minutes: data.minutes || null,
                        createdAt: new Date(createdAt).toISOString(),
                        expiresAt: new Date(createdAt + COMMAND_TTL_MS).toISOString()
                    };

                    const targetSocket =
                        deviceNamespace.sockets.get(activeSocketId);

                    if (!targetSocket) {
                        return acknowledge({
                            success: false,
                            message: "Device connection unavailable."
                        });
                    }

                    // Send command to authenticated desktop.
                    targetSocket.timeout(20000).emit(
    "device:power-command",
    command,
    async (error, result) => {
        if (error) {
            await AuditLog.create({
                actorId: socket.user._id,
                deviceId: device.deviceId,
                action: data.action,
                status: "failure",
                commandId,
                message: "Device did not acknowledge the command."
            }).catch(() => {});
            return acknowledge({
                success: false,
                commandId,
                message: "Device did not acknowledge the command."
            });
        }

        await AuditLog.create({
            actorId: socket.user._id,
            deviceId: device.deviceId,
            action: data.action,
            status: result?.success ? "success" : "failure",
            commandId,
            message: String(result?.message || "").slice(0, 500)
        }).catch((auditError) => console.error("Audit log write failed:", auditError.message));

        console.log(
            `Command ${commandId} processed by ${device.deviceName}`
        );

        acknowledge({
            ...result,
            commandId
        });
    }
);

                } catch (error) {
                    console.error(
                        "Remote command error:",
                        error.message
                    );

                    if (typeof acknowledge === "function") {
                        acknowledge({
                            success: false,
                            message: "Could not process power command."
                        });
                    }
                }
            }
        );

        socket.on("disconnect", () => {
            console.log(
                `Dashboard user disconnected: ${socket.user._id}`
            );
        });
    });

    return io;
};
