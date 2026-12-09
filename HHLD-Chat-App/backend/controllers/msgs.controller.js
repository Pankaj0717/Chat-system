import { createHash } from "node:crypto";
import Conversation from "../models/chat.model.js";

const conversationQuery = ([sender, receiver]) => sender === receiver
    ? { users: [sender, sender] }
    : { users: { $all: [sender, receiver], $size: 2 } };

export async function addMsgToConversation(participants, message) {
    const document = new Conversation({ users: participants, msgs: [message] });
    const stored = document.msgs[0];
    const append = { $push: { msgs: stored } };
    const updated = await Conversation.updateOne(conversationQuery(participants), append);
    if (updated.matchedCount === 0) {
        const users = [...participants].sort();
        // Both instances use the same primary key when starting a conversation.
        const _id = createHash("sha256").update(JSON.stringify(users)).digest("hex").slice(0, 24);
        try {
            await Conversation.updateOne({ _id }, { ...append, $setOnInsert: { users } }, {
                upsert: true, setDefaultsOnInsert: false
            });
        } catch (error) {
            if (error.code !== 11000) throw error;
            await Conversation.updateOne({ _id }, append);
        }
    }
    return stored.toObject();
}

export default async function getMsgsForConversation(req, res) {
    const { sender, receiver } = req.query;
    const username = req.chatUser.username;
    if (sender !== undefined && sender !== username) {
        return res.status(403).json({ message: "Conversation access denied" });
    }
    if (typeof receiver !== "string" || !receiver) {
        return res.status(400).json({ message: "Select a conversation" });
    }
    try {
        const conversations = await Conversation.find(conversationQuery([username, receiver])).lean();
        const messages = conversations.flatMap(({ msgs }) => msgs.filter((message) =>
            (message.sender === username && message.receiver === receiver) ||
            (message.sender === receiver && message.receiver === username)
        ));
        messages.sort((left, right) => String(left._id).localeCompare(String(right._id)));
        return res.json(messages);
    } catch (error) {
        console.error("Error fetching messages:", error.message);
        return res.status(500).json({ message: "Unable to load conversation" });
    }
}
