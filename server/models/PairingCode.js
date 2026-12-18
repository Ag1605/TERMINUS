import mongoose from "mongoose";

const pairingCodeSchema = new mongoose.Schema(
    {
        sessionId: {
            type: String,
            required: true,
            unique: true,
            index: true
        },
        // Retained to satisfy the unique index created by the previous pairing-code schema.
        codeHash: {
            type: String,
            unique: true,
            select: false
        },
        pollSecretHash: {
            type: String,
            required: true,
            select: false
        },
        deviceId: {
            type: String,
            required: true
        },
        deviceName: {
            type: String,
            required: true,
            trim: true
        },
        platform: {
            type: String,
            default: "Windows"
        },
        ownerId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null
        },
        deviceTokenEncrypted: {
            type: String,
            default: null,
            select: false
        },
        approvedAt: {
            type: Date,
            default: null
        },
        deliveredAt: {
            type: Date,
            default: null
        },
        expiresAt: {
            type: Date,
            required: true
        }
    },
    { timestamps: true }
);

pairingCodeSchema.index(
    { expiresAt: 1 },
    { expireAfterSeconds: 0 }
);

export default mongoose.model("PairingCode", pairingCodeSchema);
