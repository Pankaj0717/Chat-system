"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import TopBar from "../_components/TopBar";
import { createCodeExchange, createInvitationCredential, createRoomKey, importRoomKey, invitationCode, parseInvitation, signInvitation } from "../crypto/ghost";
import { CodeGuest } from "./CodeApproval";
import GhostRoom from "./GhostRoom";

import { ghostRequest } from "./ghostApi";

export default function GhostRooms() {
    const [codeRequest, setCodeRequest] = useState(null);
    const [session, setSession] = useState(null);
    const [pending, setPending] = useState("");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const invitationField = useRef(null);
    const joinNickname = useRef(null);
    const busy = useRef(false);

    useEffect(() => {
        const fragment = window.location.hash;
        if (!fragment) return;
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
        invitationField.current.value = fragment.slice(1);
        joinNickname.current.focus();
        // The invitation is prefilled without auto-joining or sending the fragment.
    }, []);

    async function joinSecure(value, nickname, expectedRoomId) {
        const { roomId, invitation, roomKey } = parseInvitation(value);
        if (expectedRoomId && expectedRoomId !== roomId) throw new Error("Invitation does not match this room.");
        const key = await importRoomKey(roomKey);
        const { challenge } = await ghostRequest("/" + roomId + "/challenge", { method: "POST" });
        const proof = await signInvitation(invitation, roomId, challenge, nickname);
        const result = await ghostRequest("/" + roomId + "/join", {
            method: "POST", body: { nickname, challenge, proof }
        });
        setCodeRequest(null);
        setSession({ ...result, key, code: invitationCode(roomId, invitation, roomKey) });
    }

    async function enter(event, action) {
        event.preventDefault();
        if (busy.current) return;
        busy.current = true;
        setPending(action);
        setError("");
        setNotice("");
        const fields = new FormData(event.currentTarget);
        const nickname = fields.get("nickname");
        try {
            if (!globalThis.crypto?.subtle) throw new Error("Ghost Rooms require HTTPS or localhost.");
            if (action === "create") {
                const roomKey = createRoomKey();
                const key = await importRoomKey(roomKey);
                const { invitation, verifier } = await createInvitationCredential();
                const result = await ghostRequest("", {
                    method: "POST", body: { nickname, name: fields.get("name"), minutes: Number(fields.get("minutes")), verifier }
                });
                const code = invitationCode(result.room.id, invitation, roomKey);
                setSession({ room: result.room, member: result.member, token: result.token, key, code });
            } else {
                const value = invitationField.current.value.trim();
                if (/^[A-HJ-NP-Z2-9]{6}$/i.test(value)) {
                    const exchange = await createCodeExchange();
                    const result = await ghostRequest("/code/request", {
                        method: "POST", body: { nickname, code: value.toUpperCase(), publicKey: exchange.publicKey }
                    });
                    setCodeRequest({ ...result, exchange, nickname });
                } else {
                    await joinSecure(value, nickname);
                }
            }
        } catch (failure) {
            setError(failure.message);
        } finally {
            busy.current = false;
            setPending("");
        }
    }

    const closeRoom = useCallback((message) => {
        setSession(null);
        setNotice(message);
    }, []);

    if (session) return <GhostRoom session={session} onExit={closeRoom} />;

    return (
        <div className="auth-shell">
            <TopBar ghostPage />
            <main className="ghost-entry">
                <h1>Ghost Rooms</h1>
                {notice && <p role="status" className="muted">{notice}</p>}
                {error && <p role="alert" className="error">{error}</p>}
                {codeRequest ? <CodeGuest request={codeRequest} onJoin={joinSecure} onCancel={() => setCodeRequest(null)} /> :
                <div className="ghost-forms">
                    <form method="post" className="auth-card ghost-create" onSubmit={(event) => enter(event, "create")} aria-busy={pending === "create"}>
                        <h2>Create Room</h2>
                        <label htmlFor="create-nickname">Nickname</label>
                        <input id="create-nickname" name="nickname" maxLength={32} required />
                        <label htmlFor="room-name">Room name (optional)</label>
                        <input id="room-name" name="name" maxLength={64} />
                        <label htmlFor="room-minutes">Room lifetime</label>
                        <select id="room-minutes" name="minutes" className="group-select" defaultValue="60">
                            <option value="15">15 minutes</option>
                            <option value="60">1 hour</option>
                            <option value="1440">24 hours</option>
                        </select>
                        <button className="primary" disabled={Boolean(pending)}>
                            {pending === "create" ? "Creating…" : "Create Room"}
                        </button>
                    </form>
                    <form method="post" className="auth-card ghost-join" onSubmit={(event) => enter(event, "join")} aria-busy={pending === "join"}>
                        <h2>Join Room</h2>
                        <label htmlFor="join-nickname">Nickname</label>
                        <input id="join-nickname" name="nickname" ref={joinNickname} maxLength={32} required />
                        <label htmlFor="room-invitation">Room code or secure invitation link</label>
                        <input id="room-invitation" ref={invitationField}
                            maxLength={2048} autoComplete="off" spellCheck={false} required />
                        <button className="primary" disabled={Boolean(pending)}>
                            {pending === "join" ? "Joining…" : "Join Room"}
                        </button>
                    </form>
                </div>}
            </main>
        </div>
    );
}
