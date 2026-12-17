
import Device from "../models/Device.js";
import { hashDeviceToken } from "../utils/deviceUtils.js";

const deviceAuthMiddleware = async (req, res, next) => {
    try {
        // Read the device token from Authorization header
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Device authentication required."
            });
        }

        const deviceToken = authHeader.slice(7).trim();

        if (!deviceToken || !/^[a-f0-9]{128}$/i.test(deviceToken)) {
            return res.status(401).json({
                success: false,
                message: "Invalid device credentials."
            });
        }

        // Hash the supplied token
        const credentialHash = hashDeviceToken(deviceToken);

        // Find the device using its stored credential hash
        const device = await Device.findOne({
            credentialHash,
            revokedAt: null,
            status: { $ne: "revoked" }
        }).select("+credentialHash");

        if (!device) {
            return res.status(401).json({
                success: false,
                message: "Device authentication failed."
            });
        }

        // Attach authenticated device to request
        req.device = device;

        next();

    } catch (error) {
        console.error("Device authentication error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Device authentication failed."
        });
    }
};

export default deviceAuthMiddleware;
