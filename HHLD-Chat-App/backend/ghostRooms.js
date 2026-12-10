import { createHash, createPublicKey, randomBytes, randomInt, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { json, Router } from "express";

const roomScript = readFileSync(new URL("./redis/ghostRoom.lua", import.meta.url), "utf8");
const rateScript = `
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
    return count
`;
const durations = new Set([15, 60, 1440]);
const roomIdPattern = /^(?:[A-Za-z0-9_-]{22}|g[A-Za-z0-9_-]{22})$/;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const base64url = /^[A-Za-z0-9_-]+$/;
const random = (size) => randomBytes(size).toString("base64url");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fail = (status, message) => Object.assign(new Error(message), { status });
const roomName = (id) => "ghost:" + id;
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const codePattern = /^[A-HJ-NP-Z2-9]{6}$/;
const makeCode = () => Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
const roomKey = (id) => id.length === 23 ? "ghost:{codes}:room:" + id : "ghost:{" + id + "}";
const codeKey = (code) => "ghost:{codes}:code:" + code;

function invitationVerifier(value) {
    if (!encoded(value, 91, 91)) throw fail(400, "Invalid invitation verifier");
    try {
        const key = createPublicKey({ key: Buffer.from(value, "base64url"), format: "der", type: "spki" });
        if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1") return key;
    } catch {
        // Ignore parser details from untrusted keys.
    }
    throw fail(400, "Invalid invitation verifier");
}

function exactFields(body, names) {
    return body && typeof body === "object" && !Array.isArray(body) &&
        Object.keys(body).length === names.length && names.every((name) => Object.hasOwn(body, name));
}

function label(value, max, required = false) {
    if (typeof value !== "string" || /[\p{Cc}\p{Cf}]/u.test(value) ||
        value.length > max || (required && !value.trim())) {
        throw fail(400, "Invalid nickname or room name");
    }
    return value.trim();
}

function encoded(value, min, max) {
    if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3) || !base64url.test(value)) return false;
    const decoded = Buffer.from(value, "base64url");
    return decoded.length >= min && decoded.length <= max && decoded.toString("base64url") === value;
}

export function registerGhostRooms({ app, io, redis, channel }) {
    const router = Router();
    const namespace = io.of("/ghost");

    async function run(operation, id, input = {}, challenge, code) {
        if (typeof id !== "string" || !roomIdPattern.test(id)) throw fail(400, "Invalid room ID");
        const keys = [roomKey(id)];
        if (challenge) keys.push(roomKey(id) + ":proof:" + challenge);
        if (code) keys.push(codeKey(code));
        const result = JSON.parse(await redis.eval(roomScript, keys.length, ...keys,
            operation, id, channel, JSON.stringify(input)));
        if (result.status) throw fail(result.status, result.message);
        return result;
    }

    async function limit(key, max, window) {
        if (await redis.eval(rateScript, 1, "ghost:rate:" + digest(JSON.stringify([channel, key])), window) > max) {
            throw fail(429, "Too many requests. Try again shortly.");
        }
    }

    function credential(token) {
        if (typeof token !== "string" || !secretPattern.test(token)) throw fail(401, "Guest session required");
        return digest(token);
    }

    function guest(nickname, host) {
        const token = random(32);
        return {
            token,
            input: { credential: digest(token), member: { id: random(16), nickname: label(nickname, 32, true), host } }
        };
    }

    router.use((_req, res, next) => {
        res.set("Cache-Control", "no-store");
        next();
    });

    router.use(json({ limit: "4kb" }));

    router.post("/", async (req, res) => {
        await limit("create:" + req.ip, 60, 60000);
        if (!exactFields(req.body, ["nickname", "name", "minutes", "verifier"]) || !durations.has(req.body.minutes)) {
            throw fail(400, "Choose a nickname and a supported room lifetime");
        }
        const { nickname, name, minutes, verifier } = req.body;
        const id = "g" + random(16);
        invitationVerifier(verifier);
        const { token, input } = guest(nickname, true);
        for (let attempt = 0; attempt < 8; attempt += 1) {
            const code = makeCode();
            try {
                const result = await run("create", id, {
                    ...input, name: label(name, 64), duration: minutes * 60000, verifier, code
                }, undefined, code);
                return res.status(201).json({ ...result, token });
            } catch (error) {
                if (error.status !== 409) throw error;
            }
        }
        throw fail(503, "Could not allocate a room code");
    });

    const bearer = (req) => credential(req.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1]);

    router.post("/code/request", async (req, res) => {
        await limit("code-guess:" + req.ip, 30, 60000);
        const { code, nickname, publicKey } = req.body || {};
        if (!exactFields(req.body, ["code", "nickname", "publicKey"]) ||
            typeof code !== "string" || !codePattern.test(code)) throw fail(400, "Invalid room code");
        const name = label(nickname, 32, true);
        invitationVerifier(publicKey);
        const id = await redis.get(codeKey(code));
        if (!id) throw fail(404, "Room code unavailable");
        const token = random(32);
        const requestId = random(16);
        const result = await run("codeRequest", id, {
            requestId, nickname: name, publicKey, credential: digest(token)
        }, undefined, code);
        res.status(201).json({ ...result, roomId: id, requestId, token });
    });

    router.get("/:id/code/:requestId", async (req, res) => {
        res.json(await run("codePoll", req.params.id, { requestId: req.params.requestId, credential: bearer(req) }));
    });

    router.get("/:id/code", async (req, res) => {
        res.json(await run("codeList", req.params.id, { credential: bearer(req) }));
    });

    router.post("/:id/code/:requestId", async (req, res) => {
        const { step, publicKey, iv, ciphertext } = req.body || {};
        if (step === "offer" && exactFields(req.body, ["step", "publicKey"])) {
            invitationVerifier(publicKey);
        } else if (step === "approve" && exactFields(req.body, ["step", "iv", "ciphertext"]) &&
            encoded(iv, 12, 12) && encoded(ciphertext, 32, 1024)) {
            // Only an authenticated ciphertext envelope is accepted.
        } else if (step !== "deny" || !exactFields(req.body, ["step"])) {
            throw fail(400, "Invalid approval");
        }
        res.json(await run("codeHost", req.params.id, {
            ...req.body, requestId: req.params.requestId, credential: bearer(req)
        }));
    });

    router.post("/:id/challenge", async (req, res) => {
        await limit("challenge:" + req.ip, 120, 60000);
        const challenge = random(32);
        await run("challenge", req.params.id, {}, challenge);
        res.json({ challenge });
    });

    router.post("/:id/join", async (req, res) => {
        await limit("join:" + req.ip, 120, 60000);
        if (!exactFields(req.body, ["nickname", "challenge", "proof"]) ||
            !encoded(req.body.challenge, 32, 32) || !encoded(req.body.proof, 64, 64)) {
            throw fail(400, "Invalid invitation proof");
        }
        const { challenge, proof, nickname } = req.body;
        const { id } = req.params;
        const { token, input } = guest(nickname, false);
        const { verifier } = await run("verifier", id);
        const signed = JSON.stringify(["ghost1", id, challenge, input.member.nickname]);
        if (!verify("sha256", Buffer.from(signed), {
            key: invitationVerifier(verifier), dsaEncoding: "ieee-p1363"
        }, Buffer.from(proof, "base64url"))) throw fail(403, "Invalid invitation");
        const result = await run("join", id, input, challenge);
        res.json({ ...result, token });
    });

    for (const [method, path, operation] of [
        ["get", "/:id", "get"], ["delete", "/:id/membership", "leave"], ["delete", "/:id", "burn"]
    ]) {
        router[method](path, async (req, res) => {
            const input = { credential: bearer(req) };
            const id = req.params.id;
            const code = operation === "burn" ? (await run("get", id, input)).room.shortCode : undefined;
            res.json(await run(operation, id, input, undefined, code));
        });
    }

    router.use((error, _req, res, _next) => {
        const status = Number.isInteger(error.status) ? error.status : 503;
        res.status(status).json({ message: error.type ? "Invalid request body" : status === 503 ? "Ghost Rooms are temporarily unavailable" : error.message });
    });
    app.use("/ghost-rooms", router);

    namespace.use(async (socket, next) => {
        try {
            const { roomId, token } = socket.handshake.auth;
            await limit("connect:" + socket.handshake.address, 240, 60000);
            const guestCredential = credential(token);
            const { member } = await run("get", roomId, { credential: guestCredential });
            socket.data = { roomId, credential: guestCredential, member };
            next();
        } catch (error) {
            const failure = new Error(error.status ? error.message : "Ghost Rooms are temporarily unavailable");
            failure.data = { status: error.status || 503 };
            next(failure);
        }
    });

    namespace.on("connection", async (socket) => {
        const { roomId, credential: guestCredential } = socket.data;
        const replyWithError = (error) => ({
            ok: false, status: error.status || 503,
            message: error.status ? error.message : "Ghost Rooms are temporarily unavailable"
        });
        function end() {
            socket.emit("ghost ended");
            socket.disconnect();
        }

        socket.on("ghost send", async (payload, ack) => {
            if (typeof ack !== "function") return;
            try {
                await limit("send:" + guestCredential, 30, 10000);
                if (!exactFields(payload, ["iv", "ciphertext"]) ||
                    !encoded(payload.iv, 12, 12) || !encoded(payload.ciphertext, 17, 4112)) {
                    throw fail(400, "Invalid encrypted message");
                }
                ack(await run("send", roomId, { ...payload, credential: guestCredential, id: random(16) }));
            } catch (error) {
                ack(replyWithError(error));
                if ([403, 410].includes(error.status)) end();
            }
        });

        try {
            await socket.join(roomName(roomId));
            const { room } = await run("get", roomId, { credential: guestCredential });
            if (!socket.connected) return;
            const expiry = setTimeout(end, Math.max(0, room.expiresAt - room.serverTime));
            socket.once("disconnect", () => clearTimeout(expiry));
            socket.emit("ghost roster", room);
        } catch (error) {
            if ([403, 410].includes(error.status)) end();
            else {
                socket.emit("ghost unavailable", replyWithError(error));
                socket.disconnect();
            }
        }
    });

    return function relay(event) {
        const name = roomName(event.roomId);
        if (event.type === "ghost message") namespace.to(name).emit("ghost message", event.message);
        if (event.type === "ghost roster") namespace.to(name).emit("ghost roster", event.room);
        if (event.type === "ghost ended") {
            namespace.to(name).emit("ghost ended");
            namespace.in(name).disconnectSockets();
        }
        if (event.type === "ghost left") {
            for (const socket of namespace.sockets.values()) {
                if (socket.data.roomId === event.roomId && socket.data.member.id === event.memberId) {
                    socket.disconnect();
                }
            }
            namespace.to(name).emit("ghost roster", event.room);
        }
    };
}
