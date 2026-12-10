import mongoose from "mongoose";
import dotenv from "dotenv";
import connectToMongoDB from "./db/connectTOMongoDB.js";
import GroupMessage from "./models/groupMessage.model.js";
import { subscribe, publish, checkRedis, redisCommands } from "./redis/msgsPubSub.js";
import { createChatServer } from "./app.js";

dotenv.config();
const port = process.env.PORT || 5000;
const origin = (process.env.CHAT_CLIENT_ORIGIN || "https://app.35-174-198-179.nip.io")
    .split(",").map((entry) => entry.trim()).filter(Boolean);

await connectToMongoDB();
await GroupMessage.init();
const { server } = await createChatServer({
    subscribe, publish, origin, redis: redisCommands,
    channel: process.env.CHAT_REDIS_CHANNEL || "chat:events:v1",
    ready: async () => {
        if (mongoose.connection.readyState !== 1) throw new Error("MongoDB unavailable");
        await checkRedis();
    }
});
server.listen(port, () => console.log("Chat server listening on port " + server.address().port));
