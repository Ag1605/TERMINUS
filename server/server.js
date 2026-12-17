
import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { createServer } from "http";

import connectDB from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import deviceRoutes from "./routes/deviceRoutes.js";
import Device from "./models/Device.js";
import { initializeDeviceSocket } from "./sockets/deviceSocket.js";

dotenv.config();

const app = express();
const httpServer = createServer(app);

app.use(helmet());

app.use(cors({
    origin: process.env.CLIENT_URL,
    credentials: true
}));

app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());

// Health check
app.get("/api/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "PowerPilot server is running"
    });
});

// Authentication APIs
app.use("/api/auth", authRoutes);
app.use("/api/devices", deviceRoutes);

// Initialize Socket.IO
initializeDeviceSocket(httpServer);

// Automatically mark inactive devices as offline
const checkOfflineDevices = async () => {
    try {
        const timeout = new Date(Date.now() - 90 * 1000);

        const result = await Device.updateMany(
            {
                status: "online",
                lastSeenAt: { $lt: timeout },
                revokedAt: null
            },
            {
                $set: {
                    status: "offline"
                }
            }
        );

        if (result.modifiedCount > 0) {
            console.log(
                `${result.modifiedCount} device(s) marked offline.`
            );
        }

    } catch (error) {
        console.error(
            "Offline detection error:",
            error.message
        );
    }
};

// Start server
const PORT = process.env.PORT || 5000;

const startServer = async () => {
    try {
        await connectDB();

        httpServer.listen(PORT, () => {
            console.log(`PowerPilot server running on port ${PORT}`);
            console.log("PowerPilot Socket.IO server initialized.");

            setInterval(checkOfflineDevices, 30 * 1000);
        });

    } catch (error) {
        console.error("Server startup failed:", error.message);
        process.exit(1);
    }
};

startServer();
