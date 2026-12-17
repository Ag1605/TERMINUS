
import mongoose from "mongoose";

const pairingCodeSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true
        },

        codeHash: {
            type: String,
            required: true,
            unique: true
        },

        expiresAt: {
            type: Date,
            required: true
        },

        usedAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true
    }
);

// Automatically delete expired pairing codes
pairingCodeSchema.index(
    { expiresAt: 1 },
    { expireAfterSeconds: 0 }
);

const PairingCode = mongoose.model(
    "PairingCode",
    pairingCodeSchema
);

export default PairingCode;
