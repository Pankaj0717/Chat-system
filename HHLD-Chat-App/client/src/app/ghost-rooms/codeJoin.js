import { useEffect } from "react";
import { codeExchange, createCodeExchange, openCodeInvitation, sealCodeInvitation } from "../crypto/ghost";
import { ghostRequest } from "./ghostApi";

export async function exchangeCodeInvitation(code, nickname) {
    const exchange = await createCodeExchange();
    const signal = AbortSignal.timeout(10000);
    try {
        const { roomId, requestId, token } = await ghostRequest("/code/request", {
            method: "POST", body: { nickname, code, publicKey: exchange.publicKey }, signal
        });
        while (!signal.aborted) {
            const response = await ghostRequest("/" + roomId + "/code/" + requestId, { token, signal });
            if (response.ciphertext) {
                const secrets = await codeExchange(exchange, response.hostKey, roomId, requestId, false);
                return { roomId, invitation: await openCodeInvitation(response, secrets) };
            }
            await new Promise((resolve) => setTimeout(resolve, 300));
        }
    } catch (error) {
        if (!signal.aborted) throw error;
    }
    throw new Error("Could not connect to the host. Ask them to keep their room open or send a secure invitation link.");
}

export function useCodeSharing(roomId, token, invitation) {
    useEffect(() => {
        if (!invitation) return;
        const controller = new AbortController();
        const { signal } = controller;
        let timer;
        async function share() {
            try {
                const { requests } = await ghostRequest("/" + roomId + "/code", { token, signal });
                await Promise.allSettled(requests.map(async (request) => {
                    const exchange = await createCodeExchange();
                    const secrets = await codeExchange(exchange, request.guestKey, roomId, request.id, true);
                    const envelope = await sealCodeInvitation(invitation, secrets);
                    await ghostRequest("/" + roomId + "/code/" + request.id, {
                        method: "POST", token, signal, body: { publicKey: exchange.publicKey, ...envelope }
                    });
                }));
            } catch (error) {
                if ([401, 403, 410].includes(error.status)) return;
            }
            if (!signal.aborted) timer = setTimeout(share, 750);
        }
        void share();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [roomId, token, invitation]);
}
