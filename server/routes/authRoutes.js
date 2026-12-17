
import express from "express";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { Types } from "mongoose";

import csrfMiddleware, {
    issueCsrfToken
} from "../middleware/csrfMiddleware.js";

import User from "../models/User.js";
import Session from "../models/Session.js";

import authMiddleware from "../middleware/authMiddleware.js";

import {
    generateAccessToken,
    generateRefreshToken,
    hashToken
} from "../utils/tokenUtils.js";

// Initialize router BEFORE defining any routes
const router = express.Router();

// ==========================================
// CONFIGURATION
// ==========================================

const ACCESS_TOKEN_TIME = 15 * 60 * 1000;
const REFRESH_TOKEN_TIME = 7 * 24 * 60 * 60 * 1000;

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false
});

const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false
});

// ==========================================
// COOKIE CONFIGURATION
// ==========================================

const accessCookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_TOKEN_TIME
};

const refreshCookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth",
    maxAge: REFRESH_TOKEN_TIME
};

// ==========================================
// HELPER FUNCTIONS
// ==========================================

// Create session and issue authentication cookies
const createUserSession = async (user, req, res) => {

    const refreshToken = generateRefreshToken();

    await Session.create({
        userId: user._id,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TIME),
        userAgent: req.get("user-agent") || "",
        ipAddress: req.ip || ""
    });

    const accessToken = generateAccessToken(
        user._id.toString()
    );

    res.cookie(
        "accessToken",
        accessToken,
        accessCookieOptions
    );

    res.cookie(
        "refreshToken",
        refreshToken,
        refreshCookieOptions
    );
};

// Clear authentication cookies
const clearAuthCookies = (res) => {

    res.clearCookie("accessToken", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/"
    });

    res.clearCookie("refreshToken", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/api/auth"
    });
};

// ==========================================
// CSRF PROTECTION
// ==========================================

// Obtain CSRF token before state-changing requests
router.get("/csrf", issueCsrfToken);

// Protect state-changing authentication requests
router.use(csrfMiddleware);

// ==========================================
// REGISTER
// ==========================================

router.post("/register", authLimiter, async (req, res) => {

    try {

        const { name, email, password } = req.body;

        if (
            typeof name !== "string" ||
            typeof email !== "string" ||
            typeof password !== "string" ||
            !name.trim() ||
            !email.trim() ||
            password.length < 8 ||
            Buffer.byteLength(password, "utf8") > 72
        ) {
            return res.status(400).json({
                success: false,
                message: "Enter valid registration details."
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const existingUser = await User.findOne({
            email: normalizedEmail
        });

        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "An account with this email already exists."
            });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const user = await User.create({
            name: name.trim(),
            email: normalizedEmail,
            passwordHash
        });

        await createUserSession(user, req, res);

        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            user: {
                id: user._id,
                name: user.name,
                email: user.email
            }
        });

    } catch (error) {

        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "Email already registered."
            });
        }

        console.error("Registration error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Registration failed."
        });
    }
});

// ==========================================
// LOGIN
// ==========================================

router.post("/login", authLimiter, async (req, res) => {

    try {

        const { email, password } = req.body;

        if (
            typeof email !== "string" ||
            typeof password !== "string" ||
            !email.trim() ||
            !password ||
            Buffer.byteLength(password, "utf8") > 72
        ) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required."
            });
        }

        const user = await User.findOne({
            email: email.trim().toLowerCase()
        });

        if (
            !user ||
            !(await bcrypt.compare(password, user.passwordHash))
        ) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        await createUserSession(user, req, res);

        return res.status(200).json({
            success: true,
            message: "Login successful.",
            user: {
                id: user._id,
                name: user.name,
                email: user.email
            }
        });

    } catch (error) {

        console.error("Login error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Login failed."
        });
    }
});

// ==========================================
// REFRESH ACCESS TOKEN
// ==========================================

router.post("/refresh", refreshLimiter, async (req, res) => {

    try {

        const oldRefreshToken = req.cookies?.refreshToken;

        if (!oldRefreshToken) {

            clearAuthCookies(res);

            return res.status(401).json({
                success: false,
                message: "Refresh token missing."
            });
        }

        const oldTokenHash = hashToken(oldRefreshToken);

        const newRefreshToken = generateRefreshToken();
        const newTokenHash = hashToken(newRefreshToken);

        // Atomically rotate the existing session token
        const session = await Session.findOneAndUpdate(
            {
                tokenHash: oldTokenHash,
                revokedAt: null,
                expiresAt: { $gt: new Date() }
            },
            {
                $set: {
                    tokenHash: newTokenHash,
                    expiresAt: new Date(
                        Date.now() + REFRESH_TOKEN_TIME
                    )
                }
            },
            { new: true }
        );

        if (!session) {

            clearAuthCookies(res);

            return res.status(401).json({
                success: false,
                message: "Session expired or invalid. Please log in again."
            });
        }

        const user = await User.findById(session.userId);

        if (!user) {

            await Session.updateOne(
                { _id: session._id },
                { $set: { revokedAt: new Date() } }
            );

            clearAuthCookies(res);

            return res.status(401).json({
                success: false,
                message: "User no longer exists."
            });
        }

        const newAccessToken = generateAccessToken(
            user._id.toString()
        );

        res.cookie(
            "accessToken",
            newAccessToken,
            accessCookieOptions
        );

        res.cookie(
            "refreshToken",
            newRefreshToken,
            refreshCookieOptions
        );

        return res.status(200).json({
            success: true,
            message: "Session refreshed successfully."
        });

    } catch (error) {

        console.error("Refresh error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not refresh session."
        });
    }
});

// ==========================================
// GET CURRENT USER
// ==========================================

router.get("/me", authMiddleware, (req, res) => {

    return res.status(200).json({
        success: true,
        user: {
            id: req.user._id,
            name: req.user.name,
            email: req.user.email
        }
    });
});

// ==========================================
// GET ACTIVE SESSIONS
// ==========================================

router.get("/sessions", authMiddleware, async (req, res) => {

    try {

        const sessions = await Session.find({
            userId: req.user._id,
            revokedAt: null,
            expiresAt: { $gt: new Date() }
        })
            .select("_id userAgent ipAddress createdAt expiresAt")
            .sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            sessions
        });

    } catch (error) {

        console.error("Session listing error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not retrieve sessions."
        });
    }
});

// ==========================================
// REVOKE ONE SESSION
// ==========================================

router.post(
    "/sessions/:sessionId/revoke",
    authMiddleware,
    async (req, res) => {

        try {

            const { sessionId } = req.params;

            if (!Types.ObjectId.isValid(sessionId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid session ID."
                });
            }

            const session = await Session.findOneAndUpdate(
                {
                    _id: sessionId,
                    userId: req.user._id,
                    revokedAt: null
                },
                {
                    $set: {
                        revokedAt: new Date()
                    }
                },
                { new: true }
            );

            if (!session) {
                return res.status(404).json({
                    success: false,
                    message: "Active session not found."
                });
            }

            return res.status(200).json({
                success: true,
                message: "Session revoked successfully."
            });

        } catch (error) {

            console.error("Session revocation error:", error.message);

            return res.status(500).json({
                success: false,
                message: "Could not revoke session."
            });
        }
    }
);

// ==========================================
// LOG OUT FROM ALL OTHER DEVICES
// ==========================================

router.post(
    "/sessions/revoke-others",
    authMiddleware,
    async (req, res) => {

        try {

            const refreshToken = req.cookies?.refreshToken;

            if (!refreshToken) {
                return res.status(401).json({
                    success: false,
                    message: "Current session could not be identified."
                });
            }

            const currentTokenHash = hashToken(refreshToken);

            await Session.updateMany(
                {
                    userId: req.user._id,
                    tokenHash: { $ne: currentTokenHash },
                    revokedAt: null
                },
                {
                    $set: {
                        revokedAt: new Date()
                    }
                }
            );

            return res.status(200).json({
                success: true,
                message: "Other sessions revoked successfully."
            });

        } catch (error) {

            console.error("Revoke other sessions error:", error.message);

            return res.status(500).json({
                success: false,
                message: "Could not revoke other sessions."
            });
        }
    }
);

// ==========================================
// LOGOUT
// ==========================================

router.post("/logout", async (req, res) => {

    try {

        const refreshToken = req.cookies?.refreshToken;

        if (refreshToken) {

            await Session.updateOne(
                {
                    tokenHash: hashToken(refreshToken),
                    revokedAt: null
                },
                {
                    $set: {
                        revokedAt: new Date()
                    }
                }
            );
        }

        clearAuthCookies(res);

        return res.status(200).json({
            success: true,
            message: "Logged out successfully."
        });

    } catch (error) {

        console.error("Logout error:", error.message);

        clearAuthCookies(res);

        return res.status(500).json({
            success: false,
            message: "Logout failed."
        });
    }
});

// ==========================================
// EXPORT ROUTER
// ==========================================

export default router;
