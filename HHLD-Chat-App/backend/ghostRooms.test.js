import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import Redis from "ioredis";
import { createChatServer } from "./app.js";
import {
    createInvitationCredential, createRoomKey, decryptGhostMessage, encryptGhostMessage, importRoomKey,
    invitationCode, parseInvitation, signInvitation, createCodeExchange, codeExchange, sealCodeInvitation, openCodeInvitation
} from "../client/src/app/crypto/ghost.js";

const { io: connect } = createRequire(new URL("../client/package.json", import.meta.url))("socket.io-client");
const redisUrl = process.env.GHOST_TEST_REDIS_URL ||
    (process.env.CHAT_TEST_REAL_SERVICES === "1" ? "redis://127.0.0.1:6379" : null);
const roomKeyName = (id) => "ghost:{codes}:room:" + id;
const codeKeyName = (code) => "ghost:{codes}:code:" + code;
const roomScript = readFileSync(new URL("./redis/ghostRoom.lua", import.meta.url), "utf8");
const origin = "http://localhost:3000";

test("anonymous Ghost Rooms enforce access and expire across two replicas with Redis", {
    skip: !redisUrl && "Set GHOST_TEST_REDIS_URL to run against Redis",
    timeout: 15000
}, async (t) => {
    const channel = "ghost-test:" + randomUUID();
    const redis = new Redis(redisUrl, { retryStrategy: () => null, commandTimeout: 3000 });
    const roomIds = [];
    const roomCodes = [];
    const audited = [];
    const sockets = [];
    const subscribers = [];
    const servers = [];

    t.after(async () => {
        for (const socket of sockets) socket.disconnect();
        await Promise.all(servers.map(({ io }) => io.close()));
        for (const subscriber of subscribers) subscriber.disconnect();
        try {
            if (roomIds.length) await redis.del(...roomIds.map(roomKeyName), ...roomCodes.map(codeKeyName));
        } finally {
            redis.disconnect();
        }
    });

    async function replica() {
        const commands = redis.duplicate();
        const subscriber = redis.duplicate();
        subscribers.push(commands, subscriber);
        const chat = await createChatServer({
            channel, origin, redis: commands,
            publish: (...args) => commands.publish(...args),
            subscribe: async (name, callback) => {
                subscriber.on("message", (incoming, data) => {
                    if (incoming === name) {
                        audited.push(JSON.parse(data));
                        callback(data);
                    }
                });
                await subscriber.subscribe(name);
            }
        });
        servers.push(chat);
        chat.server.listen(0, "127.0.0.1");
        await once(chat.server, "listening");
        return "http://127.0.0.1:" + chat.server.address().port;
    }

    async function request(base, path, { method = "GET", body, token, status = 200 } = {}) {
        if (body) audited.push(body);
        const response = await fetch(base + "/ghost-rooms" + path, {
            method,
            headers: {
                ...(body && { "Content-Type": "application/json" }),
                ...(token && { Authorization: "Bearer " + token })
            },
            ...(body && { body: JSON.stringify(body) })
        });
        const result = await response.json();
        assert.equal(response.status, status, JSON.stringify(result));
        return result;
    }

    function socket(base, roomId, token) {
        const client = connect(base + "/ghost", {
            transports: ["websocket"], auth: { roomId, token },
            extraHeaders: { origin }, autoConnect: false, reconnection: false
        });
        sockets.push(client);
        return client;
    }

    async function memberSocket(base, roomId, token) {
        const client = socket(base, roomId, token);
        const roster = once(client, "ghost roster", { signal: AbortSignal.timeout(3000) });
        client.connect();
        await roster;
        return client;
    }

    async function rejectedSocket(base, roomId, token, status) {
        const client = socket(base, roomId, token);
        const rejection = once(client, "connect_error", { signal: AbortSignal.timeout(3000) });
        client.connect();
        assert.equal((await rejection)[0].data.status, status);
    }

    const [first, second] = await Promise.all([replica(), replica()]);
    async function create(minutes, name = "") {
        const { invitation, verifier } = await createInvitationCredential();
        const created = await request(first, "", {
            method: "POST", body: { nickname: "Host", name, minutes, verifier }, status: 201
        });
        roomIds.push(created.room.id);
        roomCodes.push(created.room.shortCode);
        assert.match(created.room.shortCode, /^[A-HJ-NP-Z2-9]{6}$/);
        assert.equal(created.room.expiresAt - created.room.serverTime, minutes * 60000);
        assert.equal(created.member.host, true);
        assert.equal(created.invitation, undefined);
        return { ...created, invitation };
    }

    async function challenge(base, path) {
        return (await request(base, path + "/challenge", { method: "POST" })).challenge;
    }

    async function join(base, host, nickname) {
        const path = "/" + host.room.id;
        const nonce = await challenge(base, path);
        const proof = await signInvitation(host.invitation, host.room.id, nonce, nickname);
        return request(base, path + "/join", { method: "POST", body: { nickname, challenge: nonce, proof } });
    }

    // A room created before short codes still uses its old ID and Redis key.
    const legacyId = randomBytes(16).toString("base64url");
    const legacyKey = "ghost:{" + legacyId + "}";
    const legacy = await createInvitationCredential();
    const legacyCode = invitationCode(legacyId, legacy.invitation, createRoomKey());
    assert.equal(parseInvitation(legacyCode).roomId, legacyId);
    await redis.set(legacyKey, JSON.stringify({
        name: "Legacy room", expiresAt: Date.now() + 60000, verifier: legacy.verifier, version: 1, members: {}
    }), "PX", 60000);
    try {
        const legacyGuest = await join(second, { room: { id: legacyId }, invitation: legacy.invitation }, "Legacy Guest");
        assert.equal(legacyGuest.room.name, "Legacy room");
        assert.equal(legacyGuest.room.shortCode, undefined);
    } finally {
        await redis.del(legacyKey);
    }

    const roomKey = createRoomKey();
    const host = await create(15, "Design review");
    const id = host.room.id;
    const path = "/" + id;
    const code = invitationCode(id, host.invitation, roomKey);
    const invite = parseInvitation("https://chat.example/ghost-rooms#" + code);
    assert.notEqual(invite.roomKey, invite.invitation);
    assert.ok(await redis.pttl(roomKeyName(id)) > 0);

    await request(second, path, { status: 401 });
    const wrongToken = createRoomKey();
    await request(second, path, { token: wrongToken, status: 403 });
    await rejectedSocket(second, id, wrongToken, 403);
    await request(second, path + "/join", {
        method: "POST", body: { nickname: "Guest", invitation: "unexpected field" }, status: 400
    });
    const nonce = await challenge(first, path);
    const wrong = await createInvitationCredential();
    const invalid = await signInvitation(wrong.invitation, id, nonce, "Guest");
    await request(second, path + "/join", {
        method: "POST", body: { nickname: "Guest", challenge: nonce, proof: invalid }, status: 403
    });
    const proof = await signInvitation(invite.invitation, id, nonce, "Guest");
    const joinBody = { nickname: "Guest", challenge: nonce, proof };

    const alice = await memberSocket(first, id, host.token);
    const joined = once(alice, "ghost roster", { signal: AbortSignal.timeout(3000) });
    const guest = await request(second, path + "/join", {
        method: "POST", body: joinBody
    });
    await request(first, path + "/join", { method: "POST", body: joinBody, status: 403 });
    const [roster] = await joined;
    assert.deepEqual(roster.participants.map(({ nickname }) => nickname), ["Host", "Guest"]);
    assert.equal(guest.member.host, false);
    const bob = await memberSocket(second, id, guest.token);
    await request(second, path, { method: "DELETE", token: guest.token, status: 403 });
    const shortCode = host.room.shortCode;
    const mapping = codeKeyName(shortCode);
    assert.equal(await redis.get(mapping), id);
    assert.equal(await redis.pexpiretime(mapping), await redis.pexpiretime(roomKeyName(id)));
    const colliding = "collision-test";
    const collision = JSON.parse(await redis.eval(roomScript, 2, roomKeyName(colliding), mapping,
        "create", colliding, channel, "{}"));
    assert.equal(collision.status, 409);
    assert.equal(await redis.get(mapping), id);
    assert.equal(await redis.exists(roomKeyName(colliding)), 0);

    const codeGuest = await createCodeExchange();
    const pending = await request(second, "/code/request", {
        method: "POST", body: { code: shortCode, nickname: "Code Guest", publicKey: codeGuest.publicKey }, status: 201
    });
    const codePath = path + "/code/" + pending.requestId;
    assert.equal((await request(first, path + "/code", { token: host.token })).requests[0].guestKey, codeGuest.publicKey);
    await request(second, codePath, { token: guest.token, status: 403 });
    const pendingView = await request(second, codePath, { token: pending.token });
    assert.equal(pendingView.ciphertext, undefined);
    const hostExchange = await createCodeExchange();
    const hostSecrets = await codeExchange(hostExchange, codeGuest.publicKey, id, pending.requestId, true);
    const envelopeBody = { publicKey: hostExchange.publicKey, ...await sealCodeInvitation(code, hostSecrets) };
    await request(first, codePath, { method: "POST", token: guest.token, body: envelopeBody, status: 403 });
    await request(first, codePath, { method: "POST", token: host.token, body: envelopeBody });
    await request(second, codePath, { method: "POST", token: host.token, body: envelopeBody, status: 409 });
    assert.deepEqual((await request(first, path + "/code", { token: host.token })).requests, []);
    const response = await request(second, codePath, { token: pending.token });
    const guestSecrets = await codeExchange(codeGuest, response.hostKey, id, pending.requestId, false);
    const decrypted = await openCodeInvitation(response, guestSecrets);
    assert.equal(decrypted, code);
    const wrongExchange = await createCodeExchange();
    await assert.rejects(openCodeInvitation(response,
        await codeExchange(wrongExchange, response.hostKey, id, pending.requestId, false)));
    const codeMember = await join(second, { room: host.room, invitation: parseInvitation(decrypted).invitation }, "Code Guest");
    assert.equal(codeMember.member.nickname, "Code Guest");
    await request(second, path + "/membership", { method: "DELETE", token: codeMember.token });

    const plaintext = "sensitive browser-only message 🗝";
    const hostKey = await importRoomKey(roomKey);
    const guestKey = await importRoomKey(invite.roomKey);
    const envelope = await encryptGhostMessage(plaintext, hostKey, id, host.member.id);
    assert.notEqual(envelope.iv, (await encryptGhostMessage(plaintext, hostKey, id, host.member.id)).iv);
    assert.equal((await alice.emitWithAck("ghost send", { ...envelope, text: "forbidden field" })).status, 400);
    assert.equal((await alice.emitWithAck("ghost send", { ...envelope, roomKey: "forbidden field" })).status, 400);
    assert.equal((await alice.emitWithAck("ghost send", { ...envelope, iv: "bad" })).status, 400);
    assert.equal((await alice.emitWithAck("ghost send", { ...envelope, ciphertext: "invalid" })).status, 400);
    audited.push(envelope);
    const received = once(bob, "ghost message", { signal: AbortSignal.timeout(3000) });
    assert.deepEqual(await alice.emitWithAck("ghost send", envelope), { ok: true });
    const [message] = await received;
    assert.equal(await decryptGhostMessage(message, guestKey, id), plaintext);
    await assert.rejects(decryptGhostMessage(message, await importRoomKey(createRoomKey()), id));
    await assert.rejects(decryptGhostMessage({ ...message, sender: guest.member }, guestKey, id));
    assert.equal(message.sender.id, host.member.id);
    assert.equal(message.iv, envelope.iv);
    assert.equal(message.ciphertext, envelope.ciphertext);
    const reverse = await encryptGhostMessage("reply", guestKey, id, guest.member.id);
    const reply = once(alice, "ghost message", { signal: AbortSignal.timeout(3000) });
    assert.ok((await bob.emitWithAck("ghost send", reverse)).ok);
    assert.equal(await decryptGhostMessage((await reply)[0], hostKey, id), "reply");

    const alternate = await memberSocket(first, id, guest.token);
    const attempts = await Promise.all(Array.from({ length: 30 }, (_, index) =>
        (index % 2 ? bob : alternate).timeout(2000).emitWithAck("ghost send", { iv: "invalid" })));
    assert.equal(attempts.filter(({ status }) => status === 429).length, 1);

    const redisState = await redis.get(roomKeyName(id));
    for (const secret of [roomKey, plaintext, envelope.ciphertext, host.token, guest.token, host.invitation]) {
        assert.ok(!redisState.includes(secret));
    }
    assert.ok(!JSON.stringify(audited).includes(roomKey));
    assert.ok(!JSON.stringify(audited).includes(host.invitation));
    assert.ok(!JSON.stringify(audited).includes(plaintext));
    assert.deepEqual(await redis.keys(roomKeyName(id) + "*"), [roomKeyName(id)]);

    const left = once(alice, "ghost roster", { signal: AbortSignal.timeout(3000) });
    await request(second, path + "/membership", { method: "DELETE", token: guest.token });
    assert.equal((await left)[0].participants.length, 1);
    await rejectedSocket(second, id, guest.token, 403);
    const rejoined = await join(second, host, "Guest again");
    const watcher = await memberSocket(second, id, rejoined.token);
    const ended = once(watcher, "ghost ended", { signal: AbortSignal.timeout(3000) });
    await request(first, path, { method: "DELETE", token: host.token });
    await ended;
    assert.equal(await redis.exists(roomKeyName(id)), 0);
    assert.equal(await redis.exists(mapping), 0);
    await request(second, codePath, { token: pending.token, status: 410 });
    await request(second, "/code/request", {
        method: "POST", body: { code: shortCode, nickname: "Guest", publicKey: codeGuest.publicKey }, status: 404
    });
    await request(second, path + "/join", {
        method: "POST", body: joinBody, status: 410
    });
    await rejectedSocket(second, id, host.token, 410);
    await request(second, path + "/challenge", { method: "POST", status: 410 });

    const expired = await create(60);
    const expiredKey = roomKeyName(expired.room.id);
    const expiredState = JSON.parse(await redis.get(expiredKey));
    expiredState.expiresAt = Date.now() - 1000;
    await redis.set(expiredKey, JSON.stringify(expiredState), "KEEPTTL");
    await request(second, "/" + expired.room.id, { token: expired.token, status: 410 });
    assert.equal(await redis.exists(expiredKey), 0);

    const ttlRoom = await create(1440);
    const ttlKey = roomKeyName(ttlRoom.room.id);
    const ttlState = JSON.parse(await redis.get(ttlKey));
    const [seconds, micros] = await redis.time();
    ttlState.expiresAt = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000) + 1000;
    await redis.set(ttlKey, JSON.stringify(ttlState), "PXAT", ttlState.expiresAt);
    await redis.pexpireat(codeKeyName(ttlRoom.room.shortCode), ttlState.expiresAt);
    const expiring = await memberSocket(first, ttlRoom.room.id, ttlRoom.token);
    await once(expiring, "ghost ended", { signal: AbortSignal.timeout(3000) });
    await request(second, "/" + ttlRoom.room.id + "/join", {
        method: "POST", body: joinBody, status: 410
    });
    assert.equal(await redis.exists(ttlKey), 0);
    assert.equal(await redis.exists(codeKeyName(ttlRoom.room.shortCode)), 0);
    for (let i = 0; i < 30; i += 1) {
        await request(i % 2 ? first : second, "/code/request", {
            method: "POST", body: { code: shortCode, nickname: "Guess", publicKey: codeGuest.publicKey },
            status: i < 28 ? 404 : 429
        });
    }
});
