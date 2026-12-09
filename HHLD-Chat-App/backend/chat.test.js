import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";
import { createChatServer } from "./app.js";
import Group from "./models/group.model.js";
import GroupMessage from "./models/groupMessage.model.js";
import Conversation from "./models/chat.model.js";
import {
    decryptGroupMessage, decryptLiveDirectMessage, decryptMessage, encryptGroupMessage, encryptMessage
} from "../client/src/app/crypto/messages.js";

const { io: connect } = createRequire(new URL("../client/package.json", import.meta.url))("socket.io-client");

import { createChatToken, readChatToken } from "../auth-backend/controllers/session.controller.js";
import verifyAccountToken from "../auth-backend/middleware/verifyToken.js";

test("chat credentials expire and cannot authenticate as account cookies", () => {
    const requireAuth = createRequire(new URL("../auth-backend/package.json", import.meta.url));
    const jwt = requireAuth("jsonwebtoken");
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = randomUUID();
    const userId = id();
    let token;
    let status;
    const response = {
        set: () => response,
        status: (value) => { status = value; return response; },
        json: (value) => { if (value.token) token = value.token; return response; }
    };
    try {
        createChatToken({ userId }, response);
        const chatRequest = { get: () => "Bearer " + token };
        readChatToken(chatRequest, response, () => {});
        assert.equal(chatRequest.userId, userId);
        assert.ok(chatRequest.chatExpiresAt > Date.now());
        assert.ok(chatRequest.chatExpiresAt <= Date.now() + 15 * 60 * 1000);
        verifyAccountToken({ cookies: { jwt: token } }, response, () => assert.fail("Chat token authenticated an account"));
        assert.equal(status, 401);
        const expired = jwt.sign({ userId }, process.env.JWT_SECRET, { audience: "chat", expiresIn: -1 });
        readChatToken({ get: () => "Bearer " + expired }, response, () => assert.fail("Expired token authenticated a socket"));
        assert.equal(status, 401);
        const account = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: 60 });
        readChatToken({ get: () => "Bearer " + account }, response, () => assert.fail("Account token authenticated chat directly"));
        assert.equal(status, 401);
    } finally {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    }
});

const names = ["alice", "bob", "charlie"];
const id = () => String(new mongoose.Types.ObjectId());

async function identity() {
    const pair = await crypto.subtle.generateKey({
        name: "RSA-OAEP", hash: "SHA-256", modulusLength: 2048,
        publicExponent: Uint8Array.of(1, 0, 1)
    }, true, ["encrypt", "decrypt"]);
    return {
        publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
        privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey)
    };
}

function memoryModels(t) {
    const groups = [];
    const messages = [];
    const direct = [];
    const query = (rows) => {
        const result = {
            lean: () => result,
            sort: (order) => {
                const [key, direction] = Object.entries(order)[0];
                rows.sort((a, b) => direction * (typeof a[key] === "number"
                    ? a[key] - b[key] : a[key].localeCompare(b[key])));
                return result;
            },
            limit: (limit) => { rows = rows.slice(0, limit); return result; },
            then: (resolve) => Promise.resolve(structuredClone(rows)).then(resolve)
        };
        return result;
    };
    const matchesGroup = (group, filter) => (!filter._id || String(filter._id) === group._id)
        && (!filter.members || group.members.includes(filter.members))
        && (!filter.version || group.version === filter.version);
    const insert = (rows, values) => {
        const row = { _id: id(), ...structuredClone(values) };
        rows.push(row);
        return structuredClone(row);
    };
    t.mock.method(Group, "create", (values) => insert(groups, { version: 1, messageSequence: 0, ...values }));
    t.mock.method(Group, "find", (filter) => query(groups.filter((group) => matchesGroup(group, filter))));
    t.mock.method(Group, "findOne", (filter) => ({
        lean: async () => structuredClone(groups.find((group) => matchesGroup(group, filter)))
    }));
    t.mock.method(Group, "findById", (key) => Group.findOne({ _id: key }));
    t.mock.method(Group, "findOneAndUpdate", async (filter, update) => {
        const group = groups.find((entry) => matchesGroup(entry, filter));
        if (!group) return null;
        Object.assign(group, update.$set);
        for (const [key, value] of Object.entries(update.$inc)) group[key] += value;
        return structuredClone(group);
    });
    t.mock.method(GroupMessage, "findOne", async (filter) =>
        structuredClone(messages.find((message) => Object.entries(filter).every(([key, value]) => message[key] === value)))
    );
    t.mock.method(GroupMessage, "create", (values) => insert(messages, values));
    t.mock.method(GroupMessage, "findById", (key) => ({
        lean: async () => structuredClone(messages.find((message) => message._id === key))
    }));
    t.mock.method(GroupMessage, "find", (filter) => query(messages.filter((message) =>
        message.groupId === filter.groupId &&
        message.recipients.some(({ username }) => username === filter["recipients.username"]) &&
        (!filter.sequence || message.sequence < filter.sequence.$lt)
    )));
    const matchesDirect = ({ users }, filter) => Array.isArray(filter.users)
        ? JSON.stringify(users) === JSON.stringify(filter.users)
        : filter.users.$all.every((username) => users.includes(username)) && users.length === filter.users.$size;
    t.mock.method(Conversation, "create", (values) => insert(direct, values));
    t.mock.method(Conversation, "updateOne", async (filter, update, options) => {
        let row = direct.find((entry) => filter._id ? entry._id === filter._id : matchesDirect(entry, filter));
        if (!row) {
            if (!options?.upsert) return { matchedCount: 0 };
            row = { _id: filter._id, users: update.$setOnInsert.users, msgs: [] };
            direct.push(row);
        }
        row.msgs.push(JSON.parse(JSON.stringify(update.$push.msgs)));
        return { matchedCount: 1 };
    });
    t.mock.method(Conversation, "find", (filter) => query(direct.filter((entry) => matchesDirect(entry, filter))));
}

async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
}

test("authenticated groups, encrypted history and direct chats across two instances", { timeout: 25000 }, async (t) => {
    const dependencies = new EventEmitter();
    const pubsub = () => ({
        subscribe: async (channel, handler) => dependencies.on(channel, handler),
        publish: async (channel, message) => dependencies.emit(channel, message)
    });
    const realServices = process.env.CHAT_TEST_REAL_SERVICES === "1";
    const testDatabase = "chat_test_" + randomUUID().replaceAll("-", "");
    const mongoUri = "mongodb://127.0.0.1:27017/" + testDatabase;
    const redisChannel = testDatabase + ":events";
    let redis;
    if (realServices) {
        await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
        t.after(async () => {
            try { await mongoose.connection.dropDatabase(); }
            finally { await mongoose.disconnect(); }
        });
        await GroupMessage.init();
        const { default: Redis } = await import("ioredis");
        redis = new Redis({ host: "127.0.0.1", maxRetriesPerRequest: 1, retryStrategy: () => null });
        t.after(() => redis.disconnect());
    } else {
        memoryModels(t);
    }
    const users = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await identity()])));
    const auth = http.createServer((req, res) => {
        const username = req.headers.authorization?.slice("Bearer ".length);
        if (!names.includes(username)) {
            res.writeHead(401).end();
            return;
        }
        const result = req.url === "/users/chat-directory" ? names.map((name) => ({ username: name }))
            : { username, expiresAt: Date.now() + 60000 };
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    });
    const previousAuthUrl = process.env.AUTH_SERVICE_URL;
    process.env.AUTH_SERVICE_URL = await listen(auth);
    t.after(() => {
        if (previousAuthUrl === undefined) delete process.env.AUTH_SERVICE_URL;
        else process.env.AUTH_SERVICE_URL = previousAuthUrl;
        auth.close();
    });
    const firstDependencies = pubsub();
    const startBackend = async () => {
        if (!realServices) {
            const { server, io } = await createChatServer(firstDependencies);
            t.after(() => io.close());
            return listen(server);
        }
        const child = spawn(process.execPath, [fileURLToPath(new URL("./index.js", import.meta.url))], {
            cwd: tmpdir(),
            env: {
                ...process.env, PORT: "0", MONGO_URI: mongoUri,
                AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL,
                REDIS_HOST: "127.0.0.1", REDIS_PORT: "6379", REDIS_USER: "", REDIS_PWD: "",
                REDIS_TLS: "false", CHAT_REDIS_CHANNEL: redisChannel
            },
            stdio: ["ignore", "pipe", "pipe"]
        });
        const exited = once(child, "exit");
        t.after(async () => { child.kill(); await exited; });
        let diagnostic = "";
        child.stderr.on("data", (chunk) => { diagnostic += chunk.toString(); });
        for await (const line of createInterface({ input: child.stdout })) {
            const port = line.match(/^Chat server listening on port (\d+)$/)?.[1];
            if (port) return "http://127.0.0.1:" + port;
        }
        throw new Error("Chat backend did not start: " + diagnostic);
    };
    const [firstUrl, secondUrl] = await Promise.all([startBackend(), startBackend()]);
    const publishDirect = (message) => {
        const payload = JSON.stringify({ type: "direct", message });
        return realServices ? redis.publish(redisChannel, payload)
            : firstDependencies.publish("chat:events:v1", payload);
    };
    assert.equal((await fetch(firstUrl + "/healthz")).status, 200);
    assert.equal((await fetch(secondUrl + "/healthz")).status, 200);
    const request = async (url, path, token, method = "GET", body) => {
        const response = await fetch(url + path, {
            method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: body && JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };
    const socket = (url, token) => {
        const client = connect(url, { auth: { token }, transports: ["websocket"], reconnection: false });
        t.after(() => client.close());
        return client;
    };

    assert.equal((await request(firstUrl, "/groups", "invalid")).status, 401);
    assert.equal((await request(firstUrl, "/msgs?receiver=bob", "invalid")).status, 401);
    const unauthorized = socket(firstUrl, "invalid");
    assert.match((await once(unauthorized, "connect_error"))[0].message, /authentication/i);
    const alice = socket(firstUrl, "alice");
    const bob = socket(secondUrl, "bob");
    await Promise.all([once(alice, "connect"), once(bob, "connect")]);

    assert.equal((await request(firstUrl, "/groups", "alice", "POST", { name: "Invalid", members: ["ghost"] })).status, 400);
    const created = await request(firstUrl, "/groups", "alice", "POST", { name: "Friends", members: ["bob"] });
    assert.equal(created.status, 201);
    const group = created.body;
    const path = "/groups/" + group._id;
    assert.equal(group.admin, "alice");
    assert.equal((await request(secondUrl, "/groups", "bob")).body.length, 1);
    assert.equal((await request(secondUrl, path + "/messages", "charlie")).status, 403);
    assert.equal((await request(secondUrl, path + "/members", "bob", "POST", { username: "charlie" })).status, 403);

    const metadata = { groupId: group._id, sender: "alice", version: group.version, messageId: randomUUID() };
    const envelope = await encryptGroupMessage("first group message", metadata, group.members.map((username) => ({
        username, publicKey: users[username].publicKey
    })));
    const send = (client, event, payload) => client.timeout(3000).emitWithAck(event, payload);

    const bobDelivery = once(bob, "group message");
    const sent = await send(alice, "group message", { ...envelope, sender: "charlie" });
    assert.equal(sent.ok, true);
    const [delivered] = await bobDelivery;
    assert.equal(delivered.sender, "alice");
    assert.equal((await decryptGroupMessage(delivered, users.bob.privateKey)).text, "first group message");
    assert.equal((await decryptGroupMessage(sent.message, users.alice.privateKey)).text, "first group message");
    assert.equal(delivered.recipients, undefined);
    await assert.rejects(decryptGroupMessage({ ...delivered, sender: "charlie" }, users.bob.privateKey));
    await assert.rejects(decryptGroupMessage(delivered, users.charlie.privateKey));
    assert.equal((await send(alice, "group message", envelope)).message._id, sent.message._id);

    const updated = await request(firstUrl, path + "/members", "alice", "POST", { username: "charlie" });
    assert.equal(updated.status, 200);
    assert.equal((await request(secondUrl, path + "/messages", "charlie")).body.messages.length, 0);
    assert.equal((await send(alice, "group message", { ...envelope, messageId: randomUUID() })).status, 409);
    assert.equal((await send(alice, "group message", {
        ...envelope, messageId: randomUUID(), version: updated.body.version
    })).status, 400);
    const laterMetadata = { ...metadata, version: updated.body.version, messageId: randomUUID() };
    const later = await encryptGroupMessage("second group message", laterMetadata, updated.body.members.map((username) => ({
        username, publicKey: users[username].publicKey
    })));
    assert.equal((await send(alice, "group message", later)).ok, true);
    const newHistory = (await request(secondUrl, path + "/messages", "charlie")).body.messages;
    assert.equal(newHistory.length, 1);
    assert.equal((await decryptGroupMessage(newHistory[0], users.charlie.privateKey)).text, "second group message");

    assert.equal((await request(firstUrl, path + "/members", "alice", "DELETE", { username: "bob" })).status, 200);
    assert.equal((await request(secondUrl, path + "/messages", "bob")).status, 403);
    assert.equal((await send(bob, "group message", envelope)).status, 403);
    assert.equal((await request(firstUrl, path + "/leave", "alice", "POST")).body.admin, "charlie");

    const dm = await encryptMessage("direct message", "alice", "bob", users.alice.publicKey, users.bob.publicKey);
    assert.equal((await send(bob, "chat msg", dm)).status, 400);
    assert.throws(() => decryptLiveDirectMessage(
        { sender: "alice", receiver: "bob", text: "forged plaintext" }, "bob", users.bob.privateKey
    ), /Invalid encrypted live message/);
    const directDelivery = once(bob, "chat msg");
    await publishDirect({ ...dm, text: "forged plaintext" });
    await publishDirect({ ...dm, iv: "invalid" });
    assert.equal((await send(alice, "chat msg", dm)).ok, true);
    assert.equal((await decryptLiveDirectMessage((await directDelivery)[0], "bob", users.bob.privateKey)).text, "direct message");
    const directHistory = await request(secondUrl, "/msgs?receiver=alice", "bob");
    assert.equal((await decryptMessage(directHistory.body[0], "bob", users.bob.privateKey)).text, "direct message");
    assert.equal((await request(secondUrl, "/msgs?sender=alice&receiver=bob", "charlie")).status, 403);

    await Conversation.create({ users: ["charlie", "bob"], msgs: [
        { _id: id(), sender: "charlie", receiver: "bob", text: "legacy message" }
    ] });
    const legacy = (await request(secondUrl, "/msgs?receiver=charlie", "bob")).body;
    assert.equal((await decryptMessage(legacy[0], "bob", users.bob.privateKey)).text, "legacy message");
    const reply = await encryptMessage("legacy reply", "bob", "charlie", users.bob.publicKey, users.charlie.publicKey);
    assert.equal((await send(bob, "chat msg", reply)).ok, true);
    assert.equal((await request(firstUrl, "/msgs?receiver=bob", "charlie")).body.length, 2);
});
