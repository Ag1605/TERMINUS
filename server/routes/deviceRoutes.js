
import express from "express";
import mongoose from "mongoose";
import { rateLimit } from "express-rate-limit";

import Device from "../models/Device.js";
import PairingCode from "../models/PairingCode.js";

import authMiddleware from "../middleware/authMiddleware.js";
import csrfMiddleware from "../middleware/csrfMiddleware.js";
import deviceAuthMiddleware from "../middleware/deviceAuthMiddleware.js";
import AuditLog from "../models/AuditLog.js";
import { revokeConnectedDevice } from "../sockets/deviceSocket.js";

import {
    generatePairingCode,
    generateDeviceToken,
    hashDeviceToken
} from "../utils/deviceUtils.js";

const router = express.Router();

const pairLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false
});

const pairingDuration = 5 * 60 * 1000;


// ==========================================
// 1. PAIR WINDOWS DEVICE
// ==========================================

router.post("/pair", pairLimiter, async (req, res) => {
    try {
        const { code, deviceId, deviceName, platform } = req.body;

        if (
            typeof code !== "string" ||
            typeof deviceId !== "string" ||
            typeof deviceName !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId) ||
            !deviceName.trim() ||
            deviceName.trim().length > 80 ||
            code.length !== 10
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid pairing details."
            });
        }

        const existingDevice = await Device.findOne({ deviceId });

        if (existingDevice) {
            return res.status(409).json({
                success: false,
                message: "This device is already registered."
            });
        }

        const codeHash = hashDeviceToken(code.toUpperCase());

        const pairing = await PairingCode.findOneAndUpdate(
            {
                codeHash,
                usedAt: null,
                expiresAt: { $gt: new Date() }
            },
            {
                $set: { usedAt: new Date() }
            },
            { returnDocument: "after" }
        );

        if (!pairing) {
            return res.status(401).json({
                success: false,
                message: "Pairing code is invalid, expired or already used."
            });
        }

        const deviceToken = generateDeviceToken();

        const device = await Device.create({
            deviceId,
            ownerId: pairing.userId,
            deviceName: deviceName.trim(),
            platform: "Windows",
            credentialHash: hashDeviceToken(deviceToken),
            status: "offline"
        });

        return res.status(201).json({
            success: true,
            message: "Device paired successfully.",
            device: {
                id: device._id,
                deviceId: device.deviceId,
                deviceName: device.deviceName,
                platform: device.platform
            },
            deviceToken
        });

    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "Device is already registered."
            });
        }

        console.error("Device pairing error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Device pairing failed."
        });
    }
});


// ==========================================
// 2. DEVICE HEARTBEAT
// IMPORTANT: BEFORE CSRF MIDDLEWARE
// ==========================================

router.post("/heartbeat", deviceAuthMiddleware, async (req, res) => {
    try {
        const device = req.device;

        device.status = "online";
        device.lastSeenAt = new Date();

        await device.save();

        return res.status(200).json({
            success: true,
            message: "Device heartbeat received.",
            device: {
                deviceId: device.deviceId,
                deviceName: device.deviceName,
                status: device.status,
                lastSeenAt: device.lastSeenAt
            }
        });

    } catch (error) {
        console.error("Device heartbeat error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not update device heartbeat."
        });
    }
});


// ==========================================
// 3. CSRF PROTECTION
// Applies to browser-based state-changing routes below.
// ==========================================

router.use(csrfMiddleware);


// ==========================================
// 4. GENERATE PAIRING CODE
// ==========================================

router.post("/pairing-code", authMiddleware, async (req, res) => {
    try {
        await PairingCode.updateMany(
            {
                userId: req.user._id,
                usedAt: null
            },
            {
                $set: { usedAt: new Date() }
            }
        );

        const code = generatePairingCode();

        await PairingCode.create({
            userId: req.user._id,
            codeHash: hashDeviceToken(code),
            expiresAt: new Date(Date.now() + pairingDuration)
        });

        return res.status(201).json({
            success: true,
            message: "Pairing code generated.",
            code,
            expiresInSeconds: 300
        });

    } catch (error) {
        console.error("Pairing code error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not generate pairing code."
        });
    }
});


// ==========================================
// 5. GET ALL DEVICES
// ==========================================

router.get("/", authMiddleware, async (req, res) => {
    try {
        const devices = await Device.find({
            ownerId: req.user._id,
            revokedAt: null
        })
            .select("-credentialHash")
            .sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            devices
        });

    } catch (error) {
        console.error("Device listing error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not retrieve devices."
        });
    }
});


// ==========================================
// 6. REVOKE DEVICE
// ==========================================

router.delete("/:deviceId", authMiddleware, async (req, res) => {
    try {
        // The dashboard sends the MongoDB document ID, not the public deviceId.
        if (!mongoose.isValidObjectId(req.params.deviceId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid device identifier."
            });
        }

        const device = await Device.findOneAndUpdate(
            {
                _id: req.params.deviceId,
                ownerId: req.user._id,
                revokedAt: null
            },
            {
                $set: {
                    revokedAt: new Date(),
                    status: "revoked"
                }
            },
            { new: true }
        );

        if (!device) {
            return res.status(404).json({
                success: false,
                message: "Device not found or already removed."
            });
        }

        // Disconnect immediately; the device token is also invalidated in MongoDB.
        revokeConnectedDevice(device.deviceId);

        await AuditLog.create({
            actorId: req.user._id,
            deviceId: device.deviceId,
            action: "device-revoked",
            status: "success",
            message: "Device access revoked by its owner."
        }).catch((auditError) => {
            console.error("Device revocation audit failed:", auditError.message);
        });

        return res.status(200).json({
            success: true,
            message: "Device removed and access revoked."
        });

    } catch (error) {
        console.error("Device revocation error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not revoke device."
        });
    }
});


export default router;
