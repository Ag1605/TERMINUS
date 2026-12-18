
import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

import { useAuth } from "../context/useAuth";
import api from "../api/axios";

const BACKEND_URL = (
    import.meta.env.VITE_API_URL || "http://localhost:5000"
).replace(/\/+$/, "");

const Dashboard = () => {
    const { user, logout } = useAuth();

    const socketRef = useRef(null);
    const qrVideoRef = useRef(null);
    const qrStreamRef = useRef(null);
    const qrScanTimerRef = useRef(null);
    const qrProcessingRef = useRef(false);

    const [devices, setDevices] = useState([]);
    const [selectedDevice, setSelectedDevice] = useState("");
    const [socketStatus, setSocketStatus] = useState("connecting");
    const [loadingDevices, setLoadingDevices] = useState(true);
    const [busy, setBusy] = useState(false);

    const [minutes, setMinutes] = useState(5);
    const [message, setMessage] = useState("");
    const [messageType, setMessageType] = useState("info");
    const [scanningQr, setScanningQr] = useState(false);
    const [approvingPairing, setApprovingPairing] = useState(false);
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
    // SCAN AND APPROVE DESKTOP QR PAIRING
    // ==========================================

    const stopQrScanner = useCallback(() => {
        if (qrScanTimerRef.current) {
            clearInterval(qrScanTimerRef.current);
            qrScanTimerRef.current = null;
        }
        if (qrStreamRef.current) {
            qrStreamRef.current.getTracks().forEach((track) => track.stop());
            qrStreamRef.current = null;
        }
        if (qrVideoRef.current) qrVideoRef.current.srcObject = null;
        setScanningQr(false);
    }, []);

    useEffect(() => () => stopQrScanner(), [stopQrScanner]);

    const approveScannedQr = async (rawValue) => {
        if (qrProcessingRef.current) return;
        qrProcessingRef.current = true;

        try {
            const payload = JSON.parse(rawValue);
            if (
                payload?.type !== "terminus-device-pair" ||
                typeof payload.sessionId !== "string" ||
                !/^[a-f0-9]{64}$/i.test(payload.sessionId) ||
                typeof payload.backendUrl !== "string"
            ) {
                throw new Error("This is not a valid Terminus desktop QR code.");
            }

            const qrBackend = new URL(payload.backendUrl);
            const configuredBackend = new URL(BACKEND_URL);
            if (
                qrBackend.protocol !== "https:" &&
                !(qrBackend.protocol === "http:" && ["localhost", "127.0.0.1"].includes(qrBackend.hostname))
            ) {
                throw new Error("The QR code contains an insecure server address.");
            }
            if (qrBackend.origin !== configuredBackend.origin) {
                throw new Error("This QR code belongs to a different Terminus server.");
            }

            const deviceName = String(payload.deviceName || "this Windows PC").slice(0, 80);
            const confirmed = window.confirm(`Approve pairing for ${deviceName}? Only approve a PC you recognize.`);
            if (!confirmed) {
                qrProcessingRef.current = false;
                return;
            }

            setApprovingPairing(true);
            stopQrScanner();

            const response = await api.post(
                `/api/devices/pairing-sessions/${payload.sessionId}/approve`
            );
            setMessage(response.data?.message || `${deviceName} approved successfully.`);
            setMessageType("success");
            await fetchDevices();
        } catch (error) {
            setMessage(error.response?.data?.message || error.message || "Could not approve this desktop.");
            setMessageType("error");
            qrProcessingRef.current = false;
        } finally {
            setApprovingPairing(false);
        }
    };

    const startQrScanner = async () => {
        try {
            qrProcessingRef.current = false;
            if (!("BarcodeDetector" in window)) {
                throw new Error("QR scanning is not supported by this browser. Use the latest Chrome on Android or a browser with BarcodeDetector support.");
            }
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error("Camera access is unavailable. Open the dashboard over HTTPS and allow camera permission.");
            }

            const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { facingMode: { ideal: "environment" } }
            });
            qrStreamRef.current = stream;
            setScanningQr(true);
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (qrVideoRef.current) {
                qrVideoRef.current.srcObject = stream;
                await qrVideoRef.current.play();
            }

            qrScanTimerRef.current = setInterval(async () => {
                const video = qrVideoRef.current;
                if (!video || !video.videoWidth || !video.videoHeight || qrProcessingRef.current) return;
                try {
                    const results = await detector.detect(video);
                    if (results.length) await approveScannedQr(results[0].rawValue);
                } catch (error) {
                    setMessage(error.message || "Could not read QR code.");
                    setMessageType("error");
                    stopQrScanner();
                }
            }, 400);
        } catch (error) {
            stopQrScanner();
            setMessage(error.message || "Could not start the camera.");
            setMessageType("error");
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
                        Open Terminus on your PC and generate its QR code. Then scan that code here to approve the connection.
                    </p>

                    <button
                        type="button"
                        onClick={startQrScanner}
                        disabled={scanningQr || approvingPairing}
                        style={styles.secondaryButton}
                    >
                        {scanningQr ? "Camera is active..." : approvingPairing ? "Approving..." : "Scan Desktop QR"}
                    </button>

                    {scanningQr && (
                        <div style={{ marginTop: "16px" }}>
                            <video
                                ref={qrVideoRef}
                                muted
                                playsInline
                                style={{
                                    display: "block",
                                    width: "100%",
                                    maxWidth: "420px",
                                    maxHeight: "320px",
                                    margin: "0 auto",
                                    borderRadius: "10px",
                                    background: "#020617",
                                    objectFit: "cover"
                                }}
                            />
                            <button
                                type="button"
                                onClick={stopQrScanner}
                                style={{ ...styles.secondaryButton, marginTop: "12px" }}
                            >
                                Stop Camera
                            </button>
                        </div>
                    )}
                    <p style={styles.muted}>
                        Scan only a QR code displayed by your own Terminus desktop app.
                    </p>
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
