
import crypto from "crypto";

const isProduction = process.env.NODE_ENV === "production";

const cookieOptions = {
    httpOnly: false,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: "/",
    maxAge: 24 * 60 * 60 * 1000
};

// Generate and issue a CSRF token
export const issueCsrfToken = (req, res) => {
    const token = crypto.randomBytes(32).toString("hex");

    res.set("Cache-Control", "no-store");

    res.cookie("csrfToken", token, cookieOptions);

    return res.status(200).json({
        success: true,
        message: "CSRF token issued",
        csrfToken: token
    });
};

// Validate CSRF token for requests that modify data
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

    return next();
};

export default csrfMiddleware;
