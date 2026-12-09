import mongoose from "mongoose";

const recipient = new mongoose.Schema({
    username: { type: String, required: true },
    wrappedKey: { type: String, required: true }
}, { _id: false });

const schema = new mongoose.Schema({
    groupId: { type: mongoose.Schema.Types.ObjectId, required: true },
    sender: { type: String, required: true },
    messageId: { type: String, required: true },
    sequence: { type: Number, required: true },
    version: { type: Number, required: true },
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    recipients: [recipient]
}, { timestamps: true, collection: "group_messages" });

schema.index({ groupId: 1, sender: 1, messageId: 1 }, { unique: true });
schema.index({ groupId: 1, "recipients.username": 1, sequence: -1 });
export default mongoose.model("GroupMessage", schema);
