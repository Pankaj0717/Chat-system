import mongoose from "mongoose";

const schema = new mongoose.Schema({
    name: { type: String, required: true },
    admin: { type: String, default: null },
    members: [String],
    version: { type: Number, default: 1 },
    messageSequence: { type: Number, default: 0 }
}, { timestamps: true, collection: "groups" });

schema.index({ members: 1 });
export default mongoose.model("Group", schema);
