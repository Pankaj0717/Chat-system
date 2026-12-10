import express from "express";
import http from "node:http";
import { Server } from "socket.io";
import cors from "cors";
import { registerGhostRooms } from "./ghostRooms.js";
import msgsRouter from "./routes/msgs.route.js";
import { addMsgToConversation } from "./controllers/msgs.controller.js";
import { isEncryptedDirectMessage } from "./directEnvelope.js";
import { authRequest, requireChatUser } from "./chatAuth.js";
import { deliverGroupMessage, groupRouter, messageView, saveGroupMessage } from "./groups.js";


export async function createChatServer({ subscribe, publish, redis, origin, ready = async () => {}, channel = "chat:events:v1" }) {
    const app = express();
    app.use(cors({ origin }));
    const server = http.createServer(app);
    const io = new Server(server, {
        cors: { origin },
        allowRequest: (req, done) => done(null, !req.headers.origin || [].concat(origin).includes(req.headers.origin))
    });

    const ghostRelay = redis && registerGhostRooms({ app, io, redis, channel });
    app.use(express.json({ limit: "64kb" }));
    const publishEvent = (event) => publish(channel, JSON.stringify(event));
    const userRoom = (username) => "chat-user:" + username;
    const notifyGroups = (users) => publishEvent({ type: "groups", users });

    async function relay(event) {
        if (typeof event.type === "string" && event.type.startsWith("ghost ")) {
            ghostRelay?.(event);
        } else if (event.type === "direct") {
            if (isEncryptedDirectMessage(event.message)) {
                io.to(userRoom(event.message.receiver)).emit("chat msg", event.message);
            }
        } else if (event.type === "group") {
            await deliverGroupMessage(io, event.id);
        } else if (event.type === "groups") {
            io.to(event.users.map(userRoom)).emit("groups changed");
        }
    }

    io.use(async (socket, next) => {
        try {
            socket.data.user = await authRequest("/auth/chat-session", socket.handshake.auth.token);
            next();
        } catch {
            next(new Error("Chat authentication failed"));
        }
    });

    io.on("connection", (socket) => {
        const { username, expiresAt } = socket.data.user;
        socket.join(userRoom(username));
        const expiration = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now()));
        socket.once("disconnect", () => clearTimeout(expiration));

        const handle = (event, handler) => socket.on(event, async (payload, ack) => {
            const reply = typeof ack === "function" ? ack : (result) => {
                if (!result.ok) socket.emit("chat error", result);
            };
            try {
                if (Date.now() >= expiresAt) {
                    reply({ ok: false, status: 401, message: "Chat session expired" });
                    return;
                }
                reply({ ok: true, ...await handler(payload) });
            } catch (error) {
                if (!error.status) console.error("Chat request failed:", error.message);
                reply({ ok: false, status: error.status || 500, message: error.status ? error.message : "Message could not be stored" });
            }
        });

        handle("chat msg", async (payload) => {
            const { sender, receiver, ciphertext, iv, senderKey, receiverKey } = payload || {};
            if (sender !== username || !isEncryptedDirectMessage(payload)) {
                throw Object.assign(new Error("Invalid encrypted direct message"), { status: 400 });
            }
            const stored = await addMsgToConversation([username, receiver], {
                sender: username, receiver, ciphertext, iv, senderKey, receiverKey
            });
            const event = { type: "direct", message: stored };
            return { message: stored, live: await publishStored(event) };
        });

        handle("group message", async (payload) => {
            const stored = await saveGroupMessage(username, payload);
            const event = { type: "group", id: String(stored._id) };
            return { message: messageView(stored, username), live: await publishStored(event) };
        });
    });

    async function publishStored(event) {
        try {
            await publishEvent(event);
            return true;
        } catch (error) {
            console.error("Unable to publish stored message:", error.message);
            await relay(event).catch((relayError) => console.error("Local delivery failed:", relayError.message));
            return false;
        }
    }

    app.use("/msgs", requireChatUser, msgsRouter);
    app.use("/groups", groupRouter(notifyGroups));
    app.get("/healthz", async (req, res) => {
        try {
            await ready();
            res.json({ status: "ok" });
        } catch {
            res.status(503).json({ status: "unavailable" });
        }
    });
    app.get("/", (req, res) => res.send("Congratulations HHLD Folks!"));

    await subscribe(channel, async (message) => {
        try {
            await relay(JSON.parse(message));
        } catch (error) {
            console.error("Unable to process Redis event:", error.message);
        }
    }, () => io.emit("chat resync"));
    return { server, io };
}
