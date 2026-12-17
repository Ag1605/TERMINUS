
import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import QRCode from "qrcode";

import { useAuth } from "../context/useAuth";
import api from "../api/axios";

const BACKEND_URL = (
    import.meta.env.VITE_API_URL || "http://localhost:5000"
).replace(/\/+$/, "");

const Dashboard = () => {
    const { user, logout } = useAuth();

    const socketRef = useRef(null);

    const [devices, setDevices] = useState([]);
    const [selectedDevice, setSelectedDevice] = useState("");
    const [socketStatus, setSocketStatus] = useState("connecting");
    const [loadingDevices, setLoadingDevices] = useState(true);
    const [busy, setBusy] = useState(false);

    const [minutes, setMinutes] = useState(5);
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState("info");
    const [pairingCode, setPairingCode] = useState("");
    const [pairingQr, setPairingQr] = useState("");
    const [creatingPairingCode, setCreatingPairingCode] = useState(false);
    const [removingDevice, setRemovingDevice] = useState("");

    // ==========================================
    // LOAD DEVICES
    // ==========================================

    const fetchDevices = useCallback(async () => {
        try {
            const response = await api.get("/api/devices");
            const data = response.data;

            const deviceList = Array.isArray(data)
                ? data
                : data.devices || data.data?.devices || [];

            setDevices(deviceList);

            setSelectedDevice((current) => {
                if (
                    current &&
                    deviceList.some(
                        (device) => device.deviceId === current
                    )
                ) {
                    return current;
                }

                return deviceList[0]?.deviceId || "";
            });
        } catch (error) {
            console.error("Device loading failed:", error);

            setMessage(
                error.response?.data?.message ||
                "Could not load your devices."
            );

            setMessageType("error");
        } finally {
            setLoadingDevices(false);
        }
    }, []);

    useEffect(() => {
        if (user) {
            fetchDevices();
        }
    }, [user, fetchDevices]);

    // ==========================================
    // CREATE ONE-TIME DESKTOP PAIRING CODE
    // ==========================================

    const createPairingCode = async () => {
        setCreatingPairingCode(true);
        setPairingCode("");
        setPairingQr("");
        try {
            const response = await api.post("/api/devices/pairing-code");
            const code = response.data?.code;
            if (!code) throw new Error("The server did not return a pairing code.");
            const qrPayload = JSON.stringify({
                type: "powerpilot-pair",
                backendUrl: BACKEND_URL,
                code
            });
            const qrImage = await QRCode.toDataURL(qrPayload, {
                errorCorrectionLevel: "M",
                margin: 2,
                width: 260,
                color: { dark: "#0f172a", light: "#ffffff" }
            });
            setPairingCode(code);
            setPairingQr(qrImage);
            setMessage("Scan this QR code from the PowerPilot desktop app, or enter the code manually.");
            setMessageType("success");
        } catch (error) {
            setMessage(error.response?.data?.message || error.message || "Could not create pairing code.");
            setMessageType("error");
        } finally {
            setCreatingPairingCode(false);
        }
    };

    // ==========================================
    // DASHBOARD SOCKET.IO CONNECTION
    // ==========================================

    useEffect(() => {
        if (!user) return;

        const socket = io(`${BACKEND_URL}/dashboard`, {
            withCredentials: true,
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 2000,
            reconnectionDelayMax: 10000,
            timeout: 10000
        });

        socketRef.current = socket;

        socket.on("connect", () => {
            console.log("Dashboard Socket.IO connected.");

            setSocketStatus("connected");

            fetchDevices();
        });

        socket.on("disconnect", (reason) => {
            console.log("Dashboard disconnected:", reason);

            setSocketStatus("disconnected");
        });

        socket.on("connect_error", (error) => {
            console.error("Dashboard Socket.IO error:", error.message);

            setSocketStatus("error");
        });

        return () => {
            socket.disconnect();

            if (socketRef.current === socket) {
                socketRef.current = null;
            }
        };
    }, [user, fetchDevices]);

    // ==========================================
    // SEND REMOTE POWER COMMAND
    // ==========================================

    const sendPowerCommand = (action) => {
        const socket = socketRef.current;

        if (!socket || !socket.connected) {
            setMessage("Dashboard is not connected to the server.");
            setMessageType("error");
            return;
        }

        if (!selectedDevice) {
            setMessage("Please select a device.");
            setMessageType("error");
            return;
        }

        const device = devices.find(
            (item) => item.deviceId === selectedDevice
        );

        if (!device || device.status !== "online") {
            setMessage("Selected device is offline.");
            setMessageType("error");
            return;
        }

        if (
            ["shutdown", "restart"].includes(action) &&
            (
                !Number.isInteger(Number(minutes)) ||
                Number(minutes) < 1 ||
                Number(minutes) > 10080
            )
        ) {
            setMessage(
                "Enter a duration between 1 and 10080 minutes."
            );

            setMessageType("error");
            return;
        }

        const confirmed = window.confirm(
            `Are you sure you want to ${action} ${device.deviceName}?`
        );

        if (!confirmed) return;

        setBusy(true);
        setMessage("Sending command to your device...");
        setMessageType("info");

        const command = {
            deviceId: selectedDevice,
            action
        };

        if (["shutdown", "restart"].includes(action)) {
            command.minutes = Number(minutes);
        }

        socket.timeout(25000).emit(
            "dashboard:power-command",
            command,
            (error, result) => {
                setBusy(false);

                if (error) {
                    setMessage(
                        "No response received from the device. Check its connection."
                    );

                    setMessageType("error");
                    fetchDevices();
                    return;
                }

                if (result?.success) {
                    setMessage(
                        result.message || "Command executed successfully."
                    );

                    setMessageType("success");
                } else {
                    setMessage(
                        result?.message || "Command failed."
                    );

                    setMessageType("error");
                }

                fetchDevices();
            }
        );
    };

    // ==========================================
    // REVOKE / REMOVE DEVICE
    // ==========================================

    const revokeDevice = async (device) => {
        if (!device?._id || removingDevice) return;

        const confirmed = window.confirm(
            `Remove ${device.deviceName}? This will immediately revoke its access to PowerPilot.`
        );

        if (!confirmed) return;

        setRemovingDevice(device._id);
        setMessage("");
        try {
            await api.delete(`/api/devices/${device._id}`);

            setDevices((current) =>
                current.filter((item) => item._id !== device._id)
            );

            setSelectedDevice((current) =>
                current === device.deviceId
                    ? (devices.find((item) =>
                        item.deviceId !== device.deviceId
                    )?.deviceId || "")
                    : current
            );

            setMessage(`${device.deviceName} was removed and its access was revoked.`);
            setMessageType("success");
        } catch (error) {
            setMessage(
                error.response?.data?.message ||
                "Could not remove this device. Please try again."
            );
            setMessageType("error");
        } finally {
            setRemovingDevice("");
        }
    };

    // ==========================================
    // LOGOUT
    // ==========================================

    const handleLogout = async () => {
        try {
            await logout();
        } catch (error) {
            console.error("Logout failed:", error);
        }
    };

    // ==========================================
    // SELECTED DEVICE
    // ==========================================

    const selectedDeviceDetails = devices.find(
        (device) => device.deviceId === selectedDevice
    );

    const socketConnected = socketStatus === "connected";

    const deviceOnline =
        selectedDeviceDetails?.status === "online";

    // ==========================================
    // DASHBOARD UI
    // ==========================================

    return (
        <div style={styles.page}>
            <header style={styles.header}>
                <div>
                    <h1 style={styles.heading}>PowerPilot</h1>

                    <p style={styles.subtitle}>
                        Remote PC Power Management
                    </p>
                </div>

                <button
                    onClick={handleLogout}
                    style={styles.logoutButton}
                >
                    Logout
                </button>
            </header>

            <main style={styles.container}>
                {/* USER INFORMATION */}

                <section style={styles.welcomeCard}>
                    <h2>Welcome, {user?.name}!</h2>

                    <p>{user?.email}</p>

                    <div style={styles.connectionRow}>
                        <span
                            style={{
                                ...styles.statusDot,
                                background: socketConnected
                                    ? "#22c55e"
                                    : "#ef4444"
                            }}
                        />

                        Dashboard Socket.IO:{" "}
                        <strong>{socketStatus}</strong>
                    </div>
                </section>

                {/* PAIR A WINDOWS PC */}

                <section style={styles.card}>
                    <h2>Connect a Windows PC</h2>
                    <p style={styles.muted}>
                        Generate a one-time code and scan the QR from the PowerPilot desktop app camera,
                        or enter the code manually. It expires after five minutes.
                    </p>
                    <button
                        onClick={createPairingCode}
                        disabled={creatingPairingCode}
                        style={styles.secondaryButton}
                    >
                        {creatingPairingCode ? "Generating..." : "Generate Pairing Code"}
                    </button>
                    {pairingCode && (
                        <div style={{ marginTop: "16px", padding: "18px", background: "#0f172a", borderRadius: "8px", textAlign: "center" }}>
                            <div style={{ color: "#94a3b8", fontSize: "12px", marginBottom: "8px" }}>ONE-TIME PAIRING CODE</div>
                            {pairingQr && (
                                <img
                                    src={pairingQr}
                                    alt="PowerPilot one-time device pairing QR code"
                                    style={{
                                        display: "block",
                                        width: "220px",
                                        maxWidth: "100%",
                                        height: "auto",
                                        margin: "0 auto 14px",
                                        padding: "8px",
                                        background: "#ffffff",
                                        borderRadius: "8px"
                                    }}
                                />
                            )}
                            <div style={{ fontSize: "28px", fontWeight: "bold", letterSpacing: "5px" }}>{pairingCode}</div>
                            <button
                                onClick={() => navigator.clipboard?.writeText(pairingCode)}
                                style={{ ...styles.secondaryButton, marginTop: "12px" }}
                            >
                                Copy Code
                            </button>
                        </div>
                    )}
                </section>

                {/* DEVICES */}

                <section style={styles.card}>
                    <div style={styles.sectionHeader}>
                        <h2>Your Devices</h2>

                        <button
                            onClick={fetchDevices}
                            disabled={loadingDevices}
                            style={styles.secondaryButton}
                        >
                            {loadingDevices ? "Loading..." : "Refresh"}
                        </button>
                    </div>

                    {loadingDevices ? (
                        <p>Loading devices...</p>
                    ) : devices.length === 0 ? (
                        <p style={styles.muted}>
                            No devices found. Pair your Windows PC first.
                        </p>
                    ) : (
                        <div style={styles.deviceList}>
                            {devices.map((device) => (
                                <div
                                    key={device.deviceId}
                                    style={{
                                        ...styles.deviceItem,
                                        borderColor:
                                            selectedDevice === device.deviceId
                                                ? "#3b82f6"
                                                : "#374151"
                                    }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => setSelectedDevice(device.deviceId)}
                                        style={styles.deviceSelect}
                                    >
                                        <strong>{device.deviceName}</strong>
                                        <span style={styles.muted}>
                                            {device.platform || "Windows"}
                                            {device.lastSeenAt
                                                ? ` • Last seen ${new Date(device.lastSeenAt).toLocaleString()}`
                                                : " • Never connected"}
                                        </span>
                                    </button>

                                    <div style={styles.deviceActions}>
                                        <span
                                            style={{
                                                ...styles.deviceStatus,
                                                color: device.status === "online"
                                                    ? "#22c55e"
                                                    : "#ef4444"
                                            }}
                                        >
                                            {device.status}
                                        </span>

                                        <button
                                            type="button"
                                            disabled={removingDevice === device._id}
                                            onClick={() => revokeDevice(device)}
                                            style={styles.removeButton}
                                        >
                                            {removingDevice === device._id ? "Removing..." : "Remove"}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

                {/* POWER CONTROLS */}

                <section style={styles.card}>
                    <h2>Remote Power Controls</h2>

                    <p style={styles.muted}>
                        Selected device:{" "}
                        <strong>
                            {selectedDeviceDetails?.deviceName ||
                                "No device selected"}
                        </strong>
                    </p>

                    <label style={styles.label}>
                        Shutdown / Restart duration (minutes)
                    </label>

                    <input
                        type="number"
                        min="1"
                        max="10080"
                        value={minutes}
                        onChange={(event) =>
                            setMinutes(event.target.value)
                        }
                        style={styles.input}
                    />

                    <div style={styles.buttonGrid}>
                        <button
                            onClick={() => sendPowerCommand("shutdown")}
                            disabled={busy || !socketConnected || !deviceOnline}
                            style={{
                                ...styles.actionButton,
                                background: "#dc2626"
                            }}
                        >
                            Schedule Shutdown
                        </button>

                        <button
                            onClick={() => sendPowerCommand("restart")}
                            disabled={busy || !socketConnected || !deviceOnline}
                            style={{
                                ...styles.actionButton,
                                background: "#d97706"
                            }}
                        >
                            Schedule Restart
                        </button>

                        <button
                            onClick={() => sendPowerCommand("cancel")}
                            disabled={busy || !socketConnected || !deviceOnline}
                            style={{
                                ...styles.actionButton,
                                background: "#475569"
                            }}
                        >
                            Cancel Scheduled Action
                        </button>

                        <button
                            onClick={() => sendPowerCommand("sleep")}
                            disabled={busy || !socketConnected || !deviceOnline}
                            style={{
                                ...styles.actionButton,
                                background: "#2563eb"
                            }}
                        >
                            Sleep PC
                        </button>

                        <button
                            onClick={() => sendPowerCommand("hibernate")}
                            disabled={busy || !socketConnected || !deviceOnline}
                            style={{
                                ...styles.actionButton,
                                background: "#7c3aed"
                            }}
                        >
                            Hibernate PC
                        </button>
                    </div>

                    {!socketConnected && (
                        <p style={styles.warning}>
                            Waiting for dashboard server connection.
                        </p>
                    )}

                    {selectedDevice && !deviceOnline && (
                        <p style={styles.warning}>
                            Your selected device must be online.
                        </p>
                    )}

                    {busy && (
                        <p style={styles.muted}>
                            Processing command...
                        </p>
                    )}

                    {message && (
                        <div
                            style={{
                                ...styles.message,
                                color:
                                    messageType === "success"
                                        ? "#22c55e"
                                        : messageType === "error"
                                            ? "#ef4444"
                                            : "#93c5fd"
                            }}
                        >
                            {message}
                        </div>
                    )}
                </section>
            </main>
        </div>
    );
};

// ==========================================
// STYLES
// ==========================================

const styles = {
    page: {
        minHeight: "100vh",
        background: "#0f172a",
        color: "#f8fafc",
        fontFamily: "Arial, sans-serif"
    },

    header: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "20px 5%",
        borderBottom: "1px solid #334155"
    },

    heading: {
        margin: 0,
        fontSize: "28px"
    },

    subtitle: {
        color: "#94a3b8",
        margin: "5px 0 0"
    },

    logoutButton: {
        padding: "10px 20px",
        background: "#dc2626",
        color: "white",
        border: "none",
        borderRadius: "8px",
        cursor: "pointer"
    },

    container: {
        maxWidth: "900px",
        margin: "35px auto",
        padding: "0 20px"
    },

    welcomeCard: {
        background: "#1e293b",
        padding: "25px",
        borderRadius: "12px",
        marginBottom: "20px"
    },

    connectionRow: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginTop: "20px",
        fontSize: "14px"
    },

    statusDot: {
        width: "10px",
        height: "10px",
        borderRadius: "50%"
    },

    card: {
        background: "#1e293b",
        padding: "25px",
        borderRadius: "12px",
        marginBottom: "20px"
    },

    sectionHeader: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center"
    },

    secondaryButton: {
        background: "#334155",
        color: "white",
        border: "none",
        borderRadius: "7px",
        padding: "9px 15px",
        cursor: "pointer"
    },

    muted: {
        color: "#94a3b8",
        fontSize: "14px"
    },

    deviceList: {
        display: "grid",
        gap: "10px",
        marginTop: "20px"
    },

    deviceItem: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "12px",
        padding: "15px",
        background: "#0f172a",
        color: "white",
        border: "2px solid #374151",
        borderRadius: "8px"
    },

    deviceSelect: {
        display: "grid",
        gap: "5px",
        flex: 1,
        minWidth: 0,
        textAlign: "left",
        background: "transparent",
        color: "white",
        border: "none",
        cursor: "pointer"
    },

    deviceActions: {
        display: "flex",
        alignItems: "center",
        gap: "12px"
    },

    removeButton: {
        background: "#7f1d1d",
        color: "white",
        border: "1px solid #b91c1c",
        borderRadius: "7px",
        padding: "8px 12px",
        cursor: "pointer"
    },

    deviceStatus: {
        fontWeight: "bold",
        textTransform: "capitalize"
    },

    label: {
        display: "block",
        marginTop: "20px",
        marginBottom: "8px",
        fontSize: "14px"
    },

    input: {
        width: "100%",
        boxSizing: "border-box",
        padding: "12px",
        background: "#0f172a",
        color: "white",
        border: "1px solid #475569",
        borderRadius: "8px"
    },

    buttonGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
        gap: "12px",
        marginTop: "20px"
    },

    actionButton: {
        padding: "14px",
        color: "white",
        border: "none",
        borderRadius: "8px",
        cursor: "pointer",
        fontWeight: "bold"
    },

    warning: {
        color: "#fbbf24",
        fontSize: "13px",
        marginTop: "15px"
    },

    message: {
        marginTop: "20px",
        padding: "12px",
        background: "#0f172a",
        borderRadius: "8px",
        fontSize: "14px"
    }
};

export default Dashboard;
