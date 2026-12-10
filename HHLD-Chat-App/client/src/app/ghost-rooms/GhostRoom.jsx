import { useEffect, useRef, useState } from "react";
import { CodeHost } from "./CodeApproval";
import io from "socket.io-client";
import TopBar, { Avatar } from "../_components/TopBar";
import { decryptGhostMessage, encryptGhostMessage } from "../crypto/ghost";
import { apiUrl, ghostRequest } from "./ghostApi";

const messageTime = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const terminal = (status) => status === 403 || status === 410;

function countdown(milliseconds) {
    const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map((part) => String(part).padStart(2, "0")).join(":");
}

export default function GhostRoom({ session, onExit }) {
    const { room: initialRoom, member, token, key, code } = session;
    const { id } = initialRoom;
    const [room, setRoom] = useState(initialRoom);
    const [remaining, setRemaining] = useState(initialRoom.expiresAt - initialRoom.serverTime);
    const [connected, setConnected] = useState(false);
    const [messages, setMessages] = useState([]);
    const [draft, setDraft] = useState("");
    const [error, setError] = useState("");
    const [copyStatus, setCopyStatus] = useState("");
    const [busy, setBusy] = useState("");
    const socket = useRef(null);
    const list = useRef(null);
    const linkField = useRef(null);
    const action = useRef("");
    const expiration = useRef(0);

    useEffect(() => {
        let active = true;
        let deliveries = Promise.resolve();
        expiration.current = Date.now() + initialRoom.expiresAt - initialRoom.serverTime;
        const client = io(apiUrl + "/ghost", { transports: ["websocket"], auth: { roomId: id, token } });
        socket.current = client;

        function close() {
            if (active) onExit("This room has expired or ended.");
        }

        function update(view) {
            expiration.current = Date.now() + view.expiresAt - view.serverTime;
            setRoom((current) => view.version >= current.version ? view : current);
        }

        async function check() {
            try {
                const { room: view } = await ghostRequest("/" + id, { token });
                if (!active) return;
                update(view);
                if (!client.active && !client.connected) client.connect();
            } catch (failure) {
                if (active && terminal(failure.status)) close();
            }
        }

        client.on("connect", () => {
            setConnected(true);
            setError("");
        });
        client.on("disconnect", () => { if (active) setConnected(false); });
        client.on("connect_error", (failure) => {
            if (terminal(failure.data?.status)) close();
            else setError(failure.message || "Unable to connect to Ghost Rooms.");
        });
        client.on("ghost unavailable", (failure) => setError(failure.message));
        client.on("ghost roster", update);
        client.on("ghost ended", () => { if (action.current !== "burn") close(); });
        client.on("ghost message", (message) => {
            deliveries = deliveries.then(async () => {
                if (!active) return;
                const text = await decryptGhostMessage(message, key, id);
                if (active) setMessages((current) => [...current.slice(-249), { ...message, text }]);
            }).catch(() => { if (active) setError("A message could not be decrypted with this invitation."); });
        });

        const pulse = setInterval(() => {
            const left = expiration.current - Date.now();
            if (left <= 0) close();
            else setRemaining(left);
        }, 250);
        const reconciliation = setInterval(check, 10000);

        return () => {
            active = false;
            clearInterval(pulse);
            clearInterval(reconciliation);
            client.disconnect();
            socket.current = null;
        };
    }, [initialRoom, id, key, token, onExit]);

    useEffect(() => {
        if (list.current) list.current.scrollTop = list.current.scrollHeight;
    }, [messages]);

    async function send(event) {
        event.preventDefault();
        const client = socket.current;
        if (action.current || !client?.connected || !draft.trim()) return;
        action.current = "send";
        setBusy("send");
        setError("");
        try {
            const payload = await encryptGhostMessage(draft, key, id, member.id);
            const result = await client.timeout(5000).emitWithAck("ghost send", payload);
            if (!result.ok) throw Object.assign(new Error(result.message), { status: result.status });
            setDraft("");
        } catch (failure) {
            if (terminal(failure.status)) onExit("This room has expired or ended.");
            else setError(failure.message);
        } finally {
            action.current = "";
            setBusy("");
        }
    }

    async function exit(burn = false) {
        if (action.current || (burn && !window.confirm("Burn this room for everyone immediately?"))) return;
        action.current = burn ? "burn" : "leave";
        setBusy(action.current);
        setError("");
        try {
            await ghostRequest("/" + id + (burn ? "" : "/membership"), { method: "DELETE", token });
            onExit(burn ? "Room burned." : "You left the room.");
        } catch (failure) {
            if (terminal(failure.status)) onExit("This room has expired or ended.");
            else setError(failure.message);
        } finally {
            action.current = "";
            setBusy("");
        }
    }

    const link = typeof window === "undefined" ? "" : window.location.origin + "/ghost-rooms#" + code;

    async function copy(value, label) {
        try {
            await navigator.clipboard.writeText(value);
            setCopyStatus(label + " copied.");
        } catch {
            if (value === link) linkField.current.select();
            setCopyStatus("Clipboard unavailable. Select and copy the invitation manually.");
        }
    }

    return (
        <div className="chat-shell">
            <TopBar username={member.nickname} ghostPage roomActive />
            <div className="chat-layout ghost-layout">
                <aside className="sidebar ghost-sidebar" aria-label="Room information">
                    <h2>Invitation</h2>
                    {room.shortCode && <>
                        <label htmlFor="short-room-code">Room code</label>
                        <input id="short-room-code" value={room.shortCode} readOnly />
                        <button type="button" className="secondary" onClick={() => copy(room.shortCode, "Room code")}>Copy room code</button>
                    </>}
                    <input ref={linkField} aria-label="Invitation link" value={link} readOnly />
                    <div className="ghost-actions">
                        <button type="button" className="secondary" onClick={() => copy(link, "Link")}>Copy link</button>
                        <button type="button" className="secondary" onClick={() => copy(code, "Code")}>Copy code</button>
                    </div>
                    <details className="ghost-code">
                        <summary>Show invitation code</summary>
                        <input aria-label="Invitation code" value={code} readOnly />
                    </details>
                    {copyStatus && <p role="status" className="muted">{copyStatus}</p>}
                    <details className="ghost-participants" open>
                        <summary>Participants ({room.participants.length})</summary>
                        <ul>
                            {room.participants.map((person) => (
                                <li key={person.id}>
                                    <Avatar name={person.nickname} />
                                    <span>{person.nickname}{person.id === member.id ? " (You)" : ""}{person.host ? " · Host" : ""}</span>
                                </li>
                            ))}
                        </ul>
                    </details>
                    {member.host && room.shortCode && <CodeHost roomId={id} token={token} invitation={code} />}
                </aside>
                <main className="conversation">
                    <header className="conversation-header ghost-header">
                        <h1>{room.name || "Ghost Room"}</h1>
                        <span className="muted connection-status" role="status">{connected ? "Connected" : "Connecting…"}</span>
                        <span className="ghost-countdown" role="timer" aria-label="Remaining room lifetime">{countdown(remaining)}</span>
                        <div className="ghost-actions">
                            <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => exit()}>
                                {busy === "leave" ? "Leaving…" : "Leave Room"}
                            </button>
                            {member.host && <button type="button" className="secondary group-danger" disabled={Boolean(busy)} onClick={() => exit(true)}>
                                {busy === "burn" ? "Burning…" : "Burn Room"}
                            </button>}
                        </div>
                    </header>
                    <section ref={list} className="message-list" aria-label="Room messages" aria-live="polite">
                        {!messages.length && <p className="muted empty-state">No messages yet.</p>}
                        {messages.map((message) => {
                            const own = message.sender.id === member.id;
                            const date = new Date(message.createdAt);
                            return (
                                <article className="message" data-own={own} key={message.id}>
                                    {!own && <Avatar name={message.sender.nickname} />}
                                    <div className="message-content">
                                        {!own && <p className="message-meta muted">{message.sender.nickname}</p>}
                                        <p className="message-bubble">{message.text}</p>
                                        <time className="message-meta muted" dateTime={date.toISOString()}>{messageTime.format(date)}</time>
                                    </div>
                                </article>
                            );
                        })}
                    </section>
                    {error && <p role="alert" className="error chat-error">{error}</p>}
                    <form className="composer" onSubmit={send}>
                        <input aria-label="Message" placeholder="Type a message" value={draft} maxLength={4096}
                            disabled={Boolean(busy)} onChange={(event) => setDraft(event.target.value)} />
                        <button className="primary" disabled={!connected || !draft.trim() || Boolean(busy)}>
                            {busy === "send" ? "Sending…" : "Send"}
                        </button>
                    </form>
                </main>
            </div>
        </div>
    );
}
