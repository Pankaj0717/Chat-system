const authUrl = () => process.env.AUTH_SERVICE_URL || "https://auth.35-174-198-179.nip.io";

export async function authRequest(path, token) {
    if (typeof token !== "string" || !/^[\w.-]{1,2048}$/.test(token)) {
        throw Object.assign(new Error("Authentication required"), { status: 401 });
    }
    const response = await fetch(authUrl() + path, {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {
        const status = response.status === 401 ? 401 : 503;
        throw Object.assign(new Error(status === 401 ? "Invalid chat session" : "Auth service unavailable"), { status });
    }
    return response.json();
}

export async function requireChatUser(req, res, next) {
    try {
        req.chatToken = req.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
        req.chatUser = await authRequest("/auth/chat-session", req.chatToken);
        res.set("Cache-Control", "no-store");
        next();
    } catch (error) {
        res.status(error.status || 503).json({ message: error.status ? error.message : "Auth service unavailable" });
    }
}
