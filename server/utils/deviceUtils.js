
import crypto from "crypto";

// Generate device credentials
export const generateDeviceToken = () => {
    return crypto.randomBytes(64).toString("hex");
};

// Hash tokens and pairing codes
export const hashDeviceToken = (value) => {
    return crypto
        .createHash("sha256")
        .update(value)
        .digest("hex");
};
