const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const prefix = "ghost1";
const roomIdPattern = /^(?:[A-Za-z0-9_-]{22}|g[A-Za-z0-9_-]{22})$/;
const invitationPattern = /^[A-Za-z0-9_-]{80,256}$/;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;

function encode(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(value) {
    return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

export function createRoomKey() {
    return encode(crypto.getRandomValues(new Uint8Array(32)));
}

export async function createInvitationCredential() {
    const { privateKey, publicKey } = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]
    );
    return {
        invitation: encode(await crypto.subtle.exportKey("pkcs8", privateKey)),
        verifier: encode(await crypto.subtle.exportKey("spki", publicKey))
    };
}

export async function signInvitation(invitation, roomId, challenge, nickname) {
    const key = await crypto.subtle.importKey(
        "pkcs8", decode(invitation), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]
    );
    const data = encoder.encode(JSON.stringify([prefix, roomId, challenge, nickname.trim()]));
    return encode(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, data));
}

export function invitationCode(roomId, invitation, roomKey) {
    return [prefix, roomId, invitation, roomKey].join(".");
}

export function parseInvitation(value) {
    const input = value.trim();
    const fragment = input.includes("#") ? input.slice(input.indexOf("#") + 1) : input;
    const [version, roomId, invitation, roomKey, extra] = fragment.split(".");
    if (version !== prefix || extra !== undefined || !roomIdPattern.test(roomId ?? "") ||
        !invitationPattern.test(invitation ?? "") || !secretPattern.test(roomKey ?? "") ||
        encode(decode(roomKey)) !== roomKey || encode(decode(invitation)) !== invitation) {
        throw new Error("Enter a valid Ghost Rooms invitation link or code.");
    }
    return { roomId, invitation, roomKey };
}

export function importRoomKey(value) {
    return crypto.subtle.importKey("raw", decode(value), "AES-GCM", false, ["encrypt", "decrypt"]);
}

const context = (roomId, senderId) => encoder.encode(JSON.stringify([prefix, roomId, senderId]));

export async function encryptGhostMessage(text, key, roomId, senderId) {
    const bytes = encoder.encode(text);
    if (!bytes.length || bytes.length > 4096) throw new Error("Messages must be between 1 and 4,096 UTF-8 bytes.");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: context(roomId, senderId) }, key, bytes
    );
    return { iv: encode(iv), ciphertext: encode(ciphertext) };
}

export async function decryptGhostMessage(message, key, roomId) {
    const plaintext = await crypto.subtle.decrypt({
        name: "AES-GCM", iv: decode(message.iv), additionalData: context(roomId, message.sender.id)
    }, key, decode(message.ciphertext));
    return decoder.decode(plaintext);
}

export async function createCodeExchange() {
    const { privateKey, publicKey } = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]
    );
    return { privateKey, publicKey: encode(await crypto.subtle.exportKey("spki", publicKey)) };
}

export async function codeExchange(local, remote, roomId, requestId, host) {
    const publicKey = await crypto.subtle.importKey(
        "spki", decode(remote), { name: "ECDH", namedCurve: "P-256" }, false, []
    );
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, local.privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey", "deriveBits"]);
    const peers = host ? [remote, local.publicKey] : [local.publicKey, remote];
    const context = encoder.encode(JSON.stringify(["ghost-code1", roomId, requestId, ...peers]));
    const salt = await crypto.subtle.digest("SHA-256", context);
    const parameters = (purpose) => ({ name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(purpose) });
    const key = await crypto.subtle.deriveKey(parameters("invitation"), material,
        { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const safety = await crypto.subtle.deriveBits(parameters("safety-code"), material, 48);
    const safetyCode = Array.from(new Uint8Array(safety), (byte) => byte.toString(16).padStart(2, "0"))
        .join("").toUpperCase().match(/.{4}/g).join("-");
    return { key, safetyCode, context };
}

export async function sealCodeInvitation(invitation, { key, context }) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: context }, key, encoder.encode(invitation)
    );
    return { iv: encode(iv), ciphertext: encode(ciphertext) };
}

export async function openCodeInvitation({ iv, ciphertext }, { key, context }) {
    return decoder.decode(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decode(iv), additionalData: context }, key, decode(ciphertext)
    ));
}
