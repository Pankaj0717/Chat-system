export const chatOrigins = () => (process.env.CHAT_CLIENT_ORIGIN || "https://app.35-174-198-179.nip.io")
    .split(",").map((origin) => origin.trim()).filter(Boolean);

export const secureSessionCookie = () => {
    const origins = chatOrigins();
    return origins.length === 0 || !origins.every((origin) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
};
