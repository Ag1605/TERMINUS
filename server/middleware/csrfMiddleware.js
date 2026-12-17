
import crypto from "crypto";

const cookieOptions = {
    httpOnly: false,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    path: "/"
};

// Generate a CSRF token for the browser
export const issueCsrfToken = (req, res) => {
    const token = crypto.randomBytes(32).toString("hex");

    res.cookie("csrfToken", token, {
        ...cookieOptions,
        maxAge: 24 * 60 * 60 * 1000
    });

    return res.status(200).json({
        success: true,
        message: "CSRF token issued"
    });
};

// Validate CSRF token on requests that change data
const csrfMiddleware = (req, res, next) => {
    const safeMethods = ["GET", "HEAD", "OPTIONS"];

    if (safeMethods.includes(req.method)) {
        return next();
    }

    const cookieToken = req.cookies?.csrfToken;
    const headerToken = req.get("X-CSRF-Token");

    if (
        typeof cookieToken !== "string" ||
        typeof headerToken !== "string"
    ) {
        return res.status(403).json({
            success: false,
            message: "CSRF token missing"
        });
    }

    const cookieBuffer = Buffer.from(cookieToken);
    const headerBuffer = Buffer.from(headerToken);

    if (
        cookieBuffer.length !== headerBuffer.length ||
        !crypto.timingSafeEqual(cookieBuffer, headerBuffer)
    ) {
        return res.status(403).json({
            success: false,
            message: "Invalid CSRF token"
        });
    }

    next();
};

export default csrfMiddleware;
