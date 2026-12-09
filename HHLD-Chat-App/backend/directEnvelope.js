const encoded = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function bytes(value, min, max = min) {
    if (typeof value !== "string" || value.length < Math.ceil(min / 3) * 4 ||
        value.length > Math.ceil(max / 3) * 4 || !encoded.test(value)) return false;
    const length = Buffer.from(value, "base64").length;
    return length >= min && length <= max;
}

export function isEncryptedDirectMessage(message) {
    return typeof message?.sender === "string" && message.sender.length > 0 &&
        typeof message.receiver === "string" && message.receiver.length > 0 &&
        !Object.hasOwn(message, "text") &&
        bytes(message.iv, 12) && bytes(message.ciphertext, 17, 65552) &&
        bytes(message.senderKey, 128, 1024) && bytes(message.receiverKey, 128, 1024);
}
