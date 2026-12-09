"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import io from "socket.io-client";
import ChatUsers from "../_components/chatUsers";
import { useAuthStore } from "../zustand/useAuthStore";
import { useUsersStore } from "../zustand/useUsersStore";
import { useChatReceiverStore } from "../zustand/useChatReceiverStore";
import { decryptLiveDirectMessage, decryptMessage, encryptMessage, getPublicKey, encryptGroupMessage, decryptGroupMessage } from "../crypto/messages";
import { chatRequest, clearChatToken, getChatToken } from "./chatApi";
import { CreateGroup, GroupMembers } from "./GroupControls";

const authUrl = process.env.NEXT_PUBLIC_AUTH_URL;
const apiUrl = process.env.NEXT_PUBLIC_API_URL;
const primary = "rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50";

async function authRequest(path, method = "GET") {
    const response = await fetch(authUrl + path, { method, credentials: "include" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Account request failed");
    return data;
}

const privateKey = () => JSON.parse(sessionStorage.getItem("chat-private-key"));

function mergeMessages(current, incoming) {
    const messages = new Map(current.map((message) => [message._id, message]));
    incoming.forEach((message) => messages.set(message._id, message));
    return [...messages.values()].sort((a, b) =>
        (a.sequence || 0) - (b.sequence || 0) || String(a._id).localeCompare(String(b._id))
    );
}

export default function Chat() {
    const router = useRouter();
    const { authName, updateAuthName } = useAuthStore();
    const { users, updateUsers } = useUsersStore();
    const { chatReceiver, updateChatReceiver } = useChatReceiverStore();
    const socket = useRef(null);
    const rosterRequest = useRef(0);
    const [ready, setReady] = useState(false);
    const [connected, setConnected] = useState(false);
    const [connectionVersion, setConnectionVersion] = useState(0);
    const [groups, setGroups] = useState([]);
    const [groupId, setGroupId] = useState(null);
    const [creating, setCreating] = useState(false);
    const [messages, setMessages] = useState([]);
    const [before, setBefore] = useState(null);
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const group = groups.find((entry) => entry._id === groupId);
    const selected = useRef({ groupId, chatReceiver });
    useLayoutEffect(() => {
        selected.current = { groupId, chatReceiver };
    }, [groupId, chatReceiver]);

    const resetConversation = useCallback(() => {
        setMessages([]);
        setBefore(null);
        setDraft("");
    }, []);

    const refreshGroups = useCallback(async () => {
        const request = ++rosterRequest.current;
        const updated = await chatRequest("/groups");
        if (request !== rosterRequest.current) return;
        setGroups(updated);
        const activeGroupId = selected.current.groupId;
        if (activeGroupId && !updated.some((entry) => entry._id === activeGroupId)) {
            resetConversation();
            setGroupId(null);
        }
    }, [resetConversation]);

    useEffect(() => {
        let active = true;
        authRequest("/auth/me").then(({ username }) => {
            if (sessionStorage.getItem("chat-encryption-user") !== username || !privateKey()) {
                throw new Error("Unlock your encryption keys by signing in");
            }
            if (active) {
                updateAuthName(username);
                setReady(true);
            }
        }).catch(() => { if (active) router.replace("/"); });
        return () => { active = false; };
    }, [router, updateAuthName]);

    useEffect(() => {
        if (!ready) return;
        let active = true;
        authRequest("/users").then((list) => {
            if (active) updateUsers(list);
        }).catch((failure) => { if (active) setError(failure.message); });
        return () => { active = false; };
    }, [ready, updateUsers]);

    useEffect(() => {
        if (!ready || !authName) return;
        let active = true;
        let retry;
        const refresh = () => refreshGroups().catch((failure) => { if (active) setError(failure.message); });
        const client = io(apiUrl, {
            transports: ["websocket"],
            auth: (callback) => getChatToken().then((token) => callback({ token })).catch(() => callback({}))
        });
        socket.current = client;
        client.on("connect", () => {
            setConnected(true);
            setConnectionVersion((version) => version + 1);
            void refresh();
        });
        client.on("disconnect", (reason) => {
            if (!active) return;
            setConnected(false);
            if (reason === "io server disconnect") {
                clearChatToken();
                client.connect();
            }
        });
        client.on("connect_error", (failure) => {
            setError(failure.message);
            if (!client.active) {
                clearChatToken();
                retry = setTimeout(() => { if (active) client.connect(); }, 5000);
            }
        });
        client.on("groups changed", refresh);
        client.on("chat resync", () => {
            setConnectionVersion((version) => version + 1);
            void refresh();
        });
        client.on("chat error", (failure) => setError(failure.message));
        client.on("group message", async (envelope) => {
            if (selected.current.groupId !== envelope.groupId) return;
            try {
                const message = await decryptGroupMessage(envelope, privateKey());
                if (active && selected.current.groupId === envelope.groupId) {
                    setMessages((current) => mergeMessages(current, [message]));
                }
            } catch {
                if (active) setError("Unable to decrypt a group message");
            }
        });
        client.on("chat msg", async (envelope) => {
            const peer = envelope?.sender === authName ? envelope.receiver : envelope?.sender;
            if (selected.current.groupId || selected.current.chatReceiver !== peer) return;
            try {
                const message = await decryptLiveDirectMessage(envelope, authName, privateKey());
                if (active && !selected.current.groupId && selected.current.chatReceiver === peer) {
                    setMessages((current) => mergeMessages(current, [message]));
                }
            } catch {
                if (active) setError("Unable to decrypt a direct message");
            }
        });
        void refresh();
        return () => {
            active = false;
            rosterRequest.current += 1;
            clearTimeout(retry);
            client.close();
            socket.current = null;
        };
    }, [ready, authName, refreshGroups]);

    useEffect(() => {
        if (!ready || (!groupId && !chatReceiver)) return;
        let active = true;
        const load = async () => {
            const key = privateKey();
            if (groupId) {
                const page = await chatRequest("/groups/" + groupId + "/messages");
                const incoming = await Promise.all(page.messages.map((message) =>
                    decryptGroupMessage(message, key).catch(() => ({ ...message, text: "Unable to decrypt message" }))
                ));
                if (active) {
                    setMessages((current) => mergeMessages(current, incoming));
                    setBefore(page.before);
                }
            } else {
                const history = await chatRequest("/msgs?receiver=" + encodeURIComponent(chatReceiver));
                const incoming = await Promise.all(history.map((message) =>
                    decryptMessage(message, authName, key).catch(() => ({ ...message, text: "Unable to decrypt message" }))
                ));
                if (active) setMessages((current) => mergeMessages(current, incoming));
            }
        };
        load().catch((failure) => { if (active) setError(failure.message); });
        return () => { active = false; };
    }, [ready, authName, groupId, chatReceiver, connectionVersion]);

    async function loadOlder() {
        setLoadingOlder(true);
        try {
            const page = await chatRequest("/groups/" + groupId + "/messages?before=" + before);
            const incoming = await Promise.all(page.messages.map((message) =>
                decryptGroupMessage(message, privateKey()).catch(() => ({ ...message, text: "Unable to decrypt message" }))
            ));
            if (selected.current.groupId === groupId) {
                setMessages((current) => mergeMessages(current, incoming));
                setBefore(page.before);
            }
        } catch (failure) {
            setError(failure.message);
        } finally {
            setLoadingOlder(false);
        }
    }

    async function groupAction(action, username) {
        setBusy(true);
        setError("");
        try {
            const creatingGroup = action === "create";
            const path = creatingGroup ? "/groups" : "/groups/" + groupId + (action === "leave" ? "/leave" : "/members");
            const changed = await chatRequest(path, {
                method: action === "remove" ? "DELETE" : "POST",
                body: JSON.stringify(creatingGroup ? username : { username })
            });
            if (creatingGroup) {
                resetConversation();
                setCreating(false);
                setGroupId(changed._id);
            } else if (action === "leave") {
                resetConversation();
                setGroupId(null);
            }
            await refreshGroups();
        } catch (failure) {
            setError(failure.message);
            void refreshGroups().catch(() => {});
        } finally {
            setBusy(false);
        }
    }

    async function send(event) {
        event.preventDefault();
        if (!socket.current?.connected || !draft.trim() || sending) return;
        const client = socket.current;
        setSending(true);
        setError("");
        try {
            let envelope;
            if (group) {
                const publicKeys = await Promise.all(group.members.map(async (username) => ({
                    username,
                    publicKey: username === authName ? JSON.parse(sessionStorage.getItem("chat-public-key"))
                        : await getPublicKey(username, authUrl)
                })));
                envelope = await encryptGroupMessage(draft, {
                    groupId, sender: authName, messageId: crypto.randomUUID(), version: group.version
                }, publicKeys);
            } else {
                const recipient = await getPublicKey(chatReceiver, authUrl);
                envelope = await encryptMessage(draft, authName, chatReceiver,
                    JSON.parse(sessionStorage.getItem("chat-public-key")), recipient);
            }
            if (!client.connected) throw new Error("Chat disconnected. Try sending again.");
            const eventName = group ? "group message" : "chat msg";
            let result;
            try {
                result = await client.timeout(10000).emitWithAck(eventName, envelope);
            } catch (failure) {
                if (!group || !client.connected) throw failure;
                result = await client.timeout(10000).emitWithAck(eventName, envelope);
            }
            if (!result.ok) {
                if (group && [403, 409].includes(result.status)) await refreshGroups();
                throw new Error(result.message);
            }
            const sameChat = group ? selected.current.groupId === groupId
                : !selected.current.groupId && selected.current.chatReceiver === chatReceiver;
            if (sameChat) {
                setMessages((current) => mergeMessages(current, [{ ...result.message, text: draft }]));
                setDraft("");
            }
            if (!result.live) setError("Message saved. Live delivery is temporarily unavailable.");
        } catch (failure) {
            setError(failure.message);
        } finally {
            setSending(false);
        }
    }

    async function logout() {
        setBusy(true);
        try {
            await authRequest("/auth/logout", "POST");
            socket.current?.close();
            clearChatToken();
            ["chat-private-key", "chat-public-key", "chat-encryption-user", "chat-selected-receiver",
                "chat-selected-receiver-user"].forEach((key) => sessionStorage.removeItem(key));
            updateAuthName("");
            updateUsers([]);
            updateChatReceiver("");
            router.replace("/");
        } catch (failure) {
            setError(failure.message);
            setBusy(false);
        }
    }

    const visibleMessages = messages.filter((message) => groupId ? message.groupId === groupId
        : !message.groupId && (message.sender === chatReceiver || message.receiver === chatReceiver));

    if (!ready) return <div className="p-6">Restoring your chat session…</div>;

    return (
        <div className="flex h-screen divide-x">
            <aside className="w-1/3 overflow-auto sm:w-1/5">
                <ChatUsers groups={groups} groupId={groupId} onCreate={() => setCreating(true)}
                    onGroupSelect={(id) => { if (id !== groupId) resetConversation(); setError(""); setCreating(false); setGroupId(id); }}
                    onDirectSelect={(username) => { if (groupId || username !== chatReceiver) resetConversation(); setError(""); setCreating(false); setGroupId(null); }} />
            </aside>
            <main className="flex min-w-0 flex-1 flex-col">
                <header className="flex items-center justify-between gap-2 border-b p-4">
                    <h1 className="break-all text-lg font-semibold">{group?.name || chatReceiver || "Chat"}</h1>
                    <button type="button" disabled={busy} onClick={logout} className="rounded bg-red-700 px-3 py-2 text-white">
                        Log out
                    </button>
                </header>
                {creating && <CreateGroup users={users.filter((user) => user.username !== authName)}
                    pending={busy} onCreate={(data) => groupAction("create", data)} onCancel={() => setCreating(false)} />}
                {group && <GroupMembers key={groupId} group={group} users={users} username={authName}
                    pending={busy} onChange={groupAction} />}
                <section aria-label="Messages" className="flex-1 overflow-auto p-4">
                    {group && before && (
                        <button type="button" onClick={loadOlder} disabled={loadingOlder} className="text-blue-700 underline">
                            Load older messages
                        </button>
                    )}
                    {visibleMessages.map((message) => (
                        <div key={message._id} className={"mb-3 " + (message.sender === authName ? "text-right" : "text-left")}>
                            {group && <p className="text-xs text-slate-600">{message.sender}</p>}
                            <p className="inline-block max-w-full whitespace-pre-wrap break-words rounded-xl bg-blue-100 px-3 py-2">
                                {message.text}
                            </p>
                        </div>
                    ))}
                </section>
                {error && <p role="alert" className="px-4 text-sm text-red-700">{error}</p>}
                {(group || (!groupId && chatReceiver)) && (
                    <form onSubmit={send} className="flex gap-2 p-4">
                        <input aria-label="Message" placeholder={connected ? "Type your message" : "Connecting to chat…"}
                            value={draft} onChange={(event) => setDraft(event.target.value)} disabled={sending}
                            maxLength={16000} required className="min-w-0 flex-1 rounded border p-2" />
                        <button disabled={!connected || sending} className={primary}>Send</button>
                    </form>
                )}
            </main>
        </div>
    );
}
