
import express from "express";
import crypto from "crypto";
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
    generateDeviceToken,
    hashDeviceToken
} from "../utils/deviceUtils.js";

const router = express.Router();

const pollLimiter = rateLimit({ windowMs: 60 * 1000, limit: 40, standardHeaders: "draft-8", legacyHeaders: false });

const pairLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false
});

const pairingDuration = 5 * 60 * 1000;

const hashSecret = (value) =>
    crypto.createHash("sha256").update(value).digest("hex");

const pairingEncryptionKey = () => {
    const source = process.env.JWT_REFRESH_SECRET || process.env.JWT_ACCESS_SECRET;
    if (!source) throw new Error("A JWT secret is required for pairing-token encryption.");
    return crypto.createHash("sha256").update(`terminus-pairing-token:${source}`).digest();
};

const encryptPairingToken = (token) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", pairingEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
};

const decryptPairingToken = (value) => {
    const [ivText, tagText, encryptedText] = String(value || "").split(".");
    if (!ivText || !tagText || !encryptedText) throw new Error("Pairing token is unavailable.");
    const decipher = crypto.createDecipheriv("aes-256-gcm", pairingEncryptionKey(), Buffer.from(ivText, "base64"));
    decipher.setAuthTag(Buffer.from(tagText, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64")), decipher.final()]).toString("utf8");
};


// ==========================================
// 1. DESKTOP CREATES A SHORT-LIVED PAIRING SESSION
// The poll secret stays on the desktop and is never placed in the QR.
// ==========================================

router.post("/pairing-sessions", pairLimiter, async (req, res) => {
    try {
        const { deviceId, deviceName, platform } = req.body || {};
        if (
            typeof deviceId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId) ||
            typeof deviceName !== "string" ||
            !deviceName.trim() ||
            deviceName.trim().length > 80
        ) {
            return res.status(400).json({ success: false, message: "Invalid desktop details." });
        }

        if (await Device.exists({ deviceId })) {
            return res.status(409).json({ success: false, message: "This desktop is already registered." });
        }

        const sessionId = crypto.randomBytes(32).toString("hex");
        const pollSecret = crypto.randomBytes(32).toString("hex");
        await PairingCode.create({
            sessionId,
            codeHash: crypto.randomBytes(32).toString("hex"),
            pollSecretHash: hashSecret(pollSecret),
            deviceId,
            deviceName: deviceName.trim(),
            platform: typeof platform === "string" ? platform.slice(0, 30) : "Windows",
            expiresAt: new Date(Date.now() + pairingDuration)
        });

        return res.status(201).json({
            success: true,
            sessionId,
            pollSecret,
            expiresInSeconds: Math.floor(pairingDuration / 1000)
        });
    } catch (error) {
        console.error("Pairing session creation failed:", error.message);
        return res.status(500).json({ success: false, message: "Could not start desktop pairing." });
    }
});

// ==========================================
// 2. DESKTOP POLLS USING ITS PRIVATE SECRET
// The device token is delivered once, only after authenticated approval.
// ==========================================

router.get("/pairing-sessions/:sessionId/poll", pollLimiter, async (req, res) => {
    try {
        const pollSecret = req.headers["x-pairing-secret"];
        if (typeof pollSecret !== "string" || !/^[a-f0-9]{64}$/i.test(pollSecret)) {
            return res.status(401).json({ success: false, message: "Pairing session authentication required." });
        }

        const sessionQuery = {
            sessionId: req.params.sessionId,
            pollSecretHash: hashSecret(pollSecret),
            expiresAt: { $gt: new Date() },
            deliveredAt: null
        };

        const pairing = await PairingCode.findOneAndUpdate(
            { ...sessionQuery, approvedAt: { $ne: null } },
            { $set: { deliveredAt: new Date() } },
            { new: true }
        ).select("+pollSecretHash +deviceTokenEncrypted");

        if (!pairing) {
            const pending = await PairingCode.exists({
                ...sessionQuery,
                approvedAt: null
            });

            if (pending) {
                return res.status(200).json({ success: true, status: "pending" });
            }

            return res.status(404).json({
                success: false,
                status: "expired",
                message: "Pairing session expired or unavailable."
            });
        }

        const deviceToken = decryptPairingToken(pairing.deviceTokenEncrypted);
        await PairingCode.updateOne(
            { _id: pairing._id },
            { $unset: { deviceTokenEncrypted: 1 } }
        );

        return res.status(200).json({
            success: true,
            status: "approved",
            deviceToken,
            device: { deviceId: pairing.deviceId, deviceName: pairing.deviceName, platform: pairing.platform }
        });
    } catch (error) {
        console.error("Pairing poll failed:", error.message);
        return res.status(500).json({ success: false, message: "Could not check pairing status." });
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
// 5. AUTHENTICATED MOBILE DASHBOARD APPROVES THE QR SESSION
// ==========================================

router.post("/pairing-sessions/:sessionId/approve", authMiddleware, async (req, res) => {
    try {
        const pairing = await PairingCode.findOne({
            sessionId: req.params.sessionId,
            approvedAt: null,
            deliveredAt: null,
            expiresAt: { $gt: new Date() }
        });

        if (!pairing) {
            return res.status(404).json({
                success: false,
                message: "This QR session has expired, already been approved, or is invalid."
            });
        }

        if (await Device.exists({ deviceId: pairing.deviceId })) {
            return res.status(409).json({ success: false, message: "This desktop is already registered." });
        }

        const deviceToken = generateDeviceToken();
        const device = await Device.create({
            deviceId: pairing.deviceId,
            ownerId: req.user._id,
            deviceName: pairing.deviceName,
            platform: pairing.platform || "Windows",
            credentialHash: hashDeviceToken(deviceToken),
            status: "offline"
        });

        pairing.ownerId = req.user._id;
        pairing.approvedAt = new Date();
        pairing.expiresAt = new Date(Date.now() + 2 * 60 * 1000);
        pairing.deviceTokenEncrypted = encryptPairingToken(deviceToken);
        await pairing.save();

        return res.status(200).json({
            success: true,
            message: `${device.deviceName} approved. Return to the desktop app.`,
            device: { deviceId: device.deviceId, deviceName: device.deviceName, platform: device.platform }
        });
    } catch (error) {
        console.error("Pairing approval failed:", error.message);
        return res.status(500).json({ success: false, message: "Could not approve this desktop." });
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
