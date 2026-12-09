const authUrl = process.env.NEXT_PUBLIC_AUTH_URL;
const apiUrl = process.env.NEXT_PUBLIC_API_URL;
let tokenPromise;
let renewAt = 0;

export function clearChatToken() {
    tokenPromise = undefined;
    renewAt = 0;
}

export function getChatToken() {
    if (tokenPromise && Date.now() < renewAt) return tokenPromise;
    renewAt = Date.now() + 14 * 60 * 1000;
    tokenPromise = fetch(authUrl + "/auth/chat-token", { method: "POST", credentials: "include" })
        .then(async (response) => {
            if (!response.ok) throw new Error("Unable to authenticate chat. Sign in again.");
            return (await response.json()).token;
        });
    const pending = tokenPromise;
    pending.catch(() => {
        if (tokenPromise === pending) clearChatToken();
    });
    return pending;
}

export async function chatRequest(path, options = {}) {
    const token = await getChatToken();
    const response = await fetch(apiUrl + path, {
        ...options,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Chat request failed");
    return data;
}
