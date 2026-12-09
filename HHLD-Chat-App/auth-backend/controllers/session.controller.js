import { secureSessionCookie } from "../chatOrigins.js";
import jwt from "jsonwebtoken";
import User from "../models/user.model.js";

export const createChatToken = (req, res) => {
    const token = jwt.sign({ userId: req.userId }, process.env.JWT_SECRET, {
        algorithm: "HS256", audience: "chat", expiresIn: "15m"
    });
    res.set("Cache-Control", "no-store").json({ token });
};

export const readChatToken = (req, res, next) => {
    try {
        const token = req.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
        const claims = jwt.verify(token, process.env.JWT_SECRET, {
            algorithms: ["HS256"], audience: "chat"
        });
        req.userId = claims.userId;
        req.chatExpiresAt = claims.exp * 1000;
        next();
    } catch {
        res.status(401).json({ message: "Invalid chat session" });
    }
};

export const logout = (req, res) => {
    res.clearCookie("jwt", {
        httpOnly: true,
        sameSite: "strict",
        secure: secureSessionCookie()
    });
    return res.status(200).json({ message: "Logged out" });
};

export const me = async (req, res) => {
    try {
        const user = await User.findById(req.userId, "username");
        if (!user) {
            return res.status(401).json({ message: "Unauthorized: user not found" });
        }
        return res.status(200).json({ _id: user._id, username: user.username, expiresAt: req.chatExpiresAt });
    } catch (error) {
        console.error("Unable to load authenticated user:", error.message);
        return res.status(500).json({ message: "Unable to load authenticated user" });
    }
};
