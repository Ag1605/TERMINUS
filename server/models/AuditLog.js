import mongoose from "mongoose";

const auditLogSchema = new mongoose.Schema(
    {
        actorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        deviceId: { type: String, default: null, index: true },
        action: { type: String, required: true, trim: true, maxlength: 80 },
        status: { type: String, enum: ["success", "failure", "denied"], required: true },
        commandId: { type: String, default: null, index: true },
        message: { type: String, default: "", maxlength: 500 },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 180, index: true }
    },
    { versionKey: false }
);

export default mongoose.model("AuditLog", auditLogSchema);
