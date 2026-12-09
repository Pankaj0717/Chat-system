import express from "express";
import Group from "./models/group.model.js";
import GroupMessage from "./models/groupMessage.model.js";
import { authRequest, requireChatUser } from "./chatAuth.js";

const maxMembers = 50;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const validId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);
const validUsername = (name) => typeof name === "string" && name.length > 0;
const validBytes = (value, min, max = min) => {
    if (typeof value !== "string" || value.length > Math.ceil(max / 3) * 4) return false;
    const decoded = Buffer.from(value, "base64");
    return decoded.length >= min && decoded.length <= max && decoded.toString("base64") === value;
};

export function validateEnvelope(payload, members) {
    if (!validBytes(payload.iv, 12) || !validBytes(payload.ciphertext, 17, 65552) ||
        !Array.isArray(payload.recipients) || payload.recipients.length !== members.length) {
        fail(400, "Invalid encrypted group message");
    }
    const remaining = new Set(members);
    for (const recipient of payload.recipients) {
        if (!remaining.delete(recipient?.username) || !validBytes(recipient.wrappedKey, 256)) {
            fail(400, "The encrypted recipients must match the current group");
        }
    }
}

const groupView = ({ _id, name, admin, members, version }) => ({ _id, name, admin, members, version });

export function messageView(message, username) {
    const recipient = message.recipients.find((entry) => entry.username === username);
    if (!recipient) return null;
    const { _id, groupId, sender, messageId, sequence, version, ciphertext, iv, createdAt } = message;
    return { _id, groupId, sender, messageId, sequence, version, ciphertext, iv, createdAt, wrappedKey: recipient.wrappedKey };
}

async function memberGroup(id, username) {
    if (!validId(id)) fail(400, "Invalid group ID");
    const group = await Group.findOne({ _id: id, members: username }).lean();
    if (!group) fail(403, "Group membership required");
    return group;
}

export async function saveGroupMessage(username, payload) {
    const id = payload?.groupId;
    const group = await memberGroup(id, username);
    const { messageId, version, ciphertext, iv, recipients } = payload;
    if (typeof messageId !== "string" || !/^[a-f0-9-]{36}$/.test(messageId)) fail(400, "Invalid message ID");
    const identity = { groupId: id, sender: username, messageId };
    const existing = await GroupMessage.findOne(identity);
    if (existing) return existing;
    if (version !== group.version) fail(409, "Group membership changed. Refresh and retry.");
    validateEnvelope(payload, group.members);
    // This atomic reservation orders send authorization against membership edits.
    const reserved = await Group.findOneAndUpdate(
        { _id: id, version, members: username },
        { $inc: { messageSequence: 1 } },
        { new: true }
    );
    if (!reserved) fail(409, "Group membership changed. Refresh and retry.");
    try {
        return await GroupMessage.create({
            ...identity, sequence: reserved.messageSequence, version, ciphertext, iv, recipients
        });
    } catch (error) {
        if (error.code !== 11000) throw error;
        return GroupMessage.findOne(identity).orFail();
    }
}

export function groupRouter(notify) {
    const router = express.Router();
    router.use(requireChatUser);
    const handle = (handler) => async (req, res) => {
        try {
            await handler(req, res, req.chatUser.username);
        } catch (error) {
            res.status(error.status || 500).json({ message: error.status ? error.message : "Group request failed" });
        }
    };
    const notifyMembers = (members) => notify(members).catch((error) => {
        console.error("Unable to notify group members:", error.message);
    });
    router.get("/", handle(async (req, res, username) => {
        const groups = await Group.find({ members: username }).sort({ name: 1 }).lean();
        res.json(groups.map(groupView));
    }));
    router.post("/", handle(async (req, res, username) => {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
        const selected = req.body?.members;
        if (!name || name.length > 80 || !Array.isArray(selected) ||
            !selected.length || selected.length >= maxMembers || !selected.every(validUsername)) {
            fail(400, "Enter a group name and select registered users");
        }
        const members = [...new Set([username, ...selected])];
        if (members.length < 2) fail(400, "Select at least one other user");
        const directory = await authRequest("/users/chat-directory", req.chatToken);
        const registered = new Set(directory.map((user) => user.username));
        if (!members.every((member) => registered.has(member))) fail(400, "Select registered users");
        const group = await Group.create({ name, members, admin: username });
        res.status(201).json(groupView(group));
        await notifyMembers(members);
    }));
    router.get("/:id/messages", handle(async (req, res, username) => {
        const group = await memberGroup(req.params.id, username);
        const before = req.query.before === undefined ? Infinity : Number(req.query.before);
        if (before !== Infinity && (!Number.isSafeInteger(before) || before < 1)) fail(400, "Invalid history cursor");
        const query = { groupId: group._id, "recipients.username": username };
        if (before !== Infinity) query.sequence = { $lt: before };
        const messages = await GroupMessage.find(query).sort({ sequence: -1 }).limit(101).lean();
        await memberGroup(req.params.id, username);
        const hasMore = messages.length > 100;
        const page = messages.slice(0, 100);
        res.json({
            messages: page.reverse().map((message) => messageView(message, username)),
            before: hasMore ? page[0].sequence : null
        });
    }));
    const update = (action) => handle(async (req, res, username) => {
        const group = await memberGroup(req.params.id, username);
        if (action !== "leave" && group.admin !== username) fail(403, "Group admin required");
        const target = action === "leave" ? username : req.body?.username;
        if (!validUsername(target)) fail(400, "Select a registered user");
        let members;
        if (action === "add") {
            if (group.members.includes(target) || group.members.length >= maxMembers) {
                fail(409, "The user is already a member or the group is full");
            }
            const directory = await authRequest("/users/chat-directory", req.chatToken);
            if (!directory.some((user) => user.username === target)) fail(400, "Select a registered user");
            members = [...group.members, target];
        } else {
            if (!group.members.includes(target)) fail(404, "Member not found");
            members = group.members.filter((member) => member !== target);
        }
        const admin = group.admin === target ? members[0] || null : group.admin;
        const changed = await Group.findOneAndUpdate(
            { _id: group._id, version: group.version },
            { $set: { members, admin }, $inc: { version: 1 } },
            { new: true }
        );
        if (!changed) fail(409, "Group membership changed. Refresh and retry.");
        res.json(groupView(changed));
        await notifyMembers([...new Set([...group.members, ...members])]);
    });
    router.post("/:id/members", update("add"));
    router.delete("/:id/members", update("remove"));
    router.post("/:id/leave", update("leave"));
    return router;
}

export async function deliverGroupMessage(io, id) {
    if (!validId(id)) return;
    const message = await GroupMessage.findById(id).lean();
    if (!message) return;
    const group = await Group.findById(message.groupId).lean();
    for (const username of group?.members || []) {
        const envelope = messageView(message, username);
        if (envelope) io.to("chat-user:" + username).emit("group message", envelope);
    }
}
