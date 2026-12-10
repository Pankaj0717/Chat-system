import { useEffect, useState } from "react";
import { createCodeExchange, codeExchange, openCodeInvitation, sealCodeInvitation } from "../crypto/ghost";
import { ghostRequest } from "./ghostApi";

export function CodeGuest({ request, onJoin, onCancel }) {
    const { roomId, requestId, nickname, exchange, token } = request;
    const [offer, setOffer] = useState(null);
    const [proof, setProof] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let active = true;
        let timer;
        let hostKey;
        async function poll() {
            try {
                const result = await ghostRequest("/" + roomId + "/code/" + requestId, { token });
                if (!active) return;
                if (result.denied) {
                    setError("The host declined your request.");
                    return;
                }
                if (hostKey && result.hostKey !== hostKey) {
                    setProof(null);
                    setOffer(null);
                    setError("The host key changed. Start a new request.");
                    return;
                }
                if (result.hostKey) {
                    hostKey = result.hostKey;
                    const next = await codeExchange(exchange, result.hostKey, roomId, requestId, false);
                    if (!active) return;
                    setProof(next);
                    setOffer(result);
                    if (result.ciphertext) return;
                }
            } catch (failure) {
                if (!active) return;
                if ([403, 410].includes(failure.status)) {
                    setError("This request or room has expired.");
                    return;
                }
            }
            if (active) timer = setTimeout(poll, 1500);
        }
        void poll();
        return () => { active = false; clearTimeout(timer); };
    }, [roomId, requestId, exchange, token]);

    async function join() {
        setBusy(true);
        setError("");
        try {
            const invitation = await openCodeInvitation(offer, proof);
            await onJoin(invitation, nickname, roomId);
        } catch (failure) {
            setError(failure.message || "Could not verify the invitation.");
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="auth-card" aria-label="Room code request">
            <h2>Room code request</h2>
            {proof ? <>
                <p>Compare this safety code with the host by voice or through a chat you already trust.</p>
                <strong>{proof.safetyCode}</strong>
                <button className="primary" disabled={!offer?.ciphertext || busy} onClick={join}>
                    {offer?.ciphertext ? "Codes match. Join room" : "Waiting for host approval…"}
                </button>
            </> : !error && <p role="status">Waiting for the host to review your request…</p>}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        </section>
    );
}

function HostRequest({ roomId, request, token, invitation, onDone }) {
    const [proof, setProof] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function send(step) {
        setBusy(true);
        setError("");
        try {
            let body = { step };
            let next;
            if (step === "offer") {
                const exchange = await createCodeExchange();
                next = await codeExchange(exchange, request.guestKey, roomId, request.id, true);
                body.publicKey = exchange.publicKey;
            }
            if (step === "approve") body = { ...body, ...await sealCodeInvitation(invitation, proof) };
            await ghostRequest("/" + roomId + "/code/" + request.id, { method: "POST", token, body });
            if (next) setProof(next);
            else onDone(request.id);
        } catch (failure) {
            setError(failure.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="ghost-code-request">
            <strong>{request.nickname}</strong>
            {proof && <p>Compare with the guest in a trusted call or chat. <strong>{proof.safetyCode}</strong></p>}
            {!proof && request.hostKey && <p>Verification already started. Decline if you no longer have the safety code.</p>}
            <div className="ghost-actions">
                {proof ? <button className="primary" disabled={busy} onClick={() => send("approve")}>Codes match. Approve</button> :
                    !request.hostKey && <button className="secondary" disabled={busy} onClick={() => send("offer")}>Verify request</button>}
                <button className="secondary" disabled={busy} onClick={() => send("deny")}>Decline</button>
            </div>
            {error && <p role="alert" className="error">{error}</p>}
        </div>
    );
}

export function CodeHost({ roomId, token, invitation }) {
    const [requests, setRequests] = useState([]);
    useEffect(() => {
        let active = true;
        let timer;
        async function poll() {
            try {
                const result = await ghostRequest("/" + roomId + "/code", { token });
                if (active) setRequests(result.requests);
            } catch (failure) {
                if ([403, 410].includes(failure.status)) return;
            }
            if (active) timer = setTimeout(poll, 1500);
        }
        void poll();
        return () => { active = false; clearTimeout(timer); };
    }, [roomId, token]);

    return (
        <section aria-label="Room code requests">
            <h2>Room code requests</h2>
            {!requests.length && <p className="muted">No pending requests.</p>}
            {requests.map((request) => <HostRequest key={request.id} {...{ roomId, request, token, invitation }}
                onDone={(id) => setRequests((current) => current.filter((entry) => entry.id !== id))} />)}
        </section>
    );
}
