// End-to-end encryption for chat. Pure functions: no DOM, no network, no storage,
// so the same file runs in the browser and under `node --test`.
//
// Primitives (all WebCrypto): ECDH P-256, ECDSA P-256, HKDF-SHA-256, AES-256-GCM.
//
// Sending a message:
//   K   = fresh AES-256-GCM key, ct = AES-GCM(K, iv, plaintext, aad = canonical(header))
//   eph = fresh ECDH key pair; for each recipient device d:
//         kek_d = HKDF(ECDH(eph.private, d.encPub), salt = clientMessageId, info = "campusloop/v1/kek|" + d.deviceId)
//         wk_d  = AES-GCM(kek_d, iv_d, K)
//   sig = ECDSA(sender.sigPrivate, canonical({ header, iv, ct, epk, keys }))
//
// The caller must include the sender's own devices in `recipients` or the sender
// cannot read the message back on that device.

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const ENVELOPE_VERSION = 1;
export const MAX_PLAINTEXT_CHARS = 4000;

export class CryptoError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "CryptoError";
        this.code = code;
    }
}

// ---- encoding helpers --------------------------------------------------------------------

export function toBase64(bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = "";
    for (let i = 0; i < view.length; i += 0x8000) {
        binary += String.fromCharCode.apply(null, view.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

export function fromBase64(text) {
    if (typeof text !== "string") throw new CryptoError("format", "Expected a base64 string.");
    try {
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    } catch (error) {
        throw new CryptoError("format", "Invalid base64.");
    }
}

// Deterministic JSON (sorted keys) so both sides sign and authenticate identical bytes.
export function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value).sort()
            .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

function randomBytes(length) {
    return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

// ---- device keys -------------------------------------------------------------------------

// Private keys are non-extractable: page script can use them but never read them out.
export async function generateDeviceKeys() {
    const enc = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const sig = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    return { enc, sig };
}

export async function exportPublicKey(key) {
    return toBase64(await subtle.exportKey("raw", key));
}

export function importEncPublicKey(base64) {
    return importPublic(base64, { name: "ECDH", namedCurve: "P-256" }, []);
}

export function importSigPublicKey(base64) {
    return importPublic(base64, { name: "ECDSA", namedCurve: "P-256" }, ["verify"]);
}

async function importPublic(base64, algorithm, usages) {
    const raw = fromBase64(base64);
    if (raw.length !== 65 || raw[0] !== 4) throw new CryptoError("format", "Not an uncompressed P-256 public key.");
    try {
        return await subtle.importKey("raw", raw, algorithm, true, usages);
    } catch (error) {
        throw new CryptoError("format", "Invalid public key.");
    }
}

// ---- key wrapping ------------------------------------------------------------------------

async function deriveKek(privateKey, publicKey, clientMessageId, deviceId) {
    const shared = await subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
    const material = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: encoder.encode(clientMessageId),
            info: encoder.encode(`campusloop/v1/kek|${deviceId}`)
        },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
    );
}

function signedBytes(envelope) {
    return encoder.encode(canonical({
        header: envelope.header,
        iv: envelope.iv,
        ct: envelope.ct,
        epk: envelope.epk,
        keys: envelope.keys
    }));
}

// ---- encrypt -----------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {{kind: string}} options.plaintext      JSON-serialisable message body, e.g. { kind: "text", text: "hi" }
 * @param {string} options.conversationId
 * @param {string} options.clientMessageId
 * @param {string} options.senderUid
 * @param {string} options.senderDeviceId
 * @param {CryptoKey} options.sigPrivateKey       the sending device's ECDSA private key
 * @param {{deviceId: string, encPub: string}[]} options.recipients  every device that should be able to read it
 * @returns {Promise<object>} the envelope (JSON.stringify it to send)
 */
export async function encryptMessage(options) {
    const { plaintext, conversationId, clientMessageId, senderUid, senderDeviceId, sigPrivateKey, recipients } = options;
    if (!recipients || recipients.length === 0) throw new CryptoError("recipients", "No recipient devices.");
    if (plaintext && plaintext.kind === "text" && String(plaintext.text).length > MAX_PLAINTEXT_CHARS) {
        throw new CryptoError("too-long", `Messages are limited to ${MAX_PLAINTEXT_CHARS} characters.`);
    }

    const header = {
        v: ENVELOPE_VERSION,
        conversationId,
        clientMessageId,
        senderUid,
        senderDeviceId,
        sentAt: new Date().toISOString()
    };

    const messageKey = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
    const iv = randomBytes(12);
    const ct = await subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode(canonical(header)) },
        messageKey,
        encoder.encode(JSON.stringify(plaintext))
    );

    const rawMessageKey = await subtle.exportKey("raw", messageKey);
    const ephemeral = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const epk = await exportPublicKey(ephemeral.publicKey);

    const keys = [];
    for (const recipient of recipients) {
        const publicKey = await importEncPublicKey(recipient.encPub);
        const kek = await deriveKek(ephemeral.privateKey, publicKey, clientMessageId, recipient.deviceId);
        const wrapIv = randomBytes(12);
        const wrapped = await subtle.encrypt({ name: "AES-GCM", iv: wrapIv }, kek, rawMessageKey);
        keys.push({ deviceId: recipient.deviceId, iv: toBase64(wrapIv), wk: toBase64(wrapped) });
    }

    const envelope = { header, iv: toBase64(iv), ct: toBase64(ct), epk, keys };
    const signature = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, sigPrivateKey, signedBytes(envelope));
    envelope.sig = toBase64(signature);
    return envelope;
}

// ---- decrypt -----------------------------------------------------------------------------

/**
 * Verifies, then decrypts. Never returns text for a message that fails any check.
 *
 * @param {object} options
 * @param {object|string} options.envelope
 * @param {string} options.deviceId                 this device's id
 * @param {CryptoKey} options.encPrivateKey         this device's ECDH private key
 * @param {(uid: string, deviceId: string) => Promise<string|null>} options.resolveSenderSigKey
 *        returns the sender device's pinned ECDSA public key (base64), or null if unknown
 * @param {{conversationId?: string, senderUid?: string}} [options.expect]
 *        what the server claimed; a mismatch means the message was moved or forged
 * @returns {Promise<{plaintext: any, header: object, messageKey: string}>}
 */
export async function decryptMessage(options) {
    const { deviceId, encPrivateKey, resolveSenderSigKey, expect } = options;
    let envelope = options.envelope;
    if (typeof envelope === "string") {
        try { envelope = JSON.parse(envelope); }
        catch (error) { throw new CryptoError("format", "Envelope is not valid JSON."); }
    }

    if (!envelope || typeof envelope !== "object" || !envelope.header || !Array.isArray(envelope.keys)
        || typeof envelope.iv !== "string" || typeof envelope.ct !== "string"
        || typeof envelope.epk !== "string" || typeof envelope.sig !== "string") {
        throw new CryptoError("format", "Envelope is malformed.");
    }
    const { header } = envelope;
    if (header.v !== ENVELOPE_VERSION) throw new CryptoError("version", "Unsupported message version.");

    if (expect) {
        if (expect.conversationId !== undefined && header.conversationId !== expect.conversationId)
            throw new CryptoError("context", "Message belongs to a different conversation.");
        if (expect.senderUid !== undefined && header.senderUid !== expect.senderUid)
            throw new CryptoError("context", "Message sender does not match.");
    }

    // 1. Authenticate the sender before touching anything else.
    const senderSigPub = await resolveSenderSigKey(header.senderUid, header.senderDeviceId);
    if (!senderSigPub) throw new CryptoError("unknown-sender", "Message is from an unknown device.");
    const verifyKey = await importSigPublicKey(senderSigPub);
    const valid = await subtle.verify(
        { name: "ECDSA", hash: "SHA-256" }, verifyKey, fromBase64(envelope.sig), signedBytes(envelope));
    if (!valid) throw new CryptoError("signature", "Message signature is invalid.");

    // 2. Unwrap the message key meant for this device.
    const entry = envelope.keys.find(key => key && key.deviceId === deviceId);
    if (!entry) throw new CryptoError("no-key", "This message was sent before this browser was set up.");

    let messageKey;
    let raw;
    try {
        const kek = await deriveKek(encPrivateKey, await importEncPublicKey(envelope.epk), header.clientMessageId, deviceId);
        raw = await subtle.decrypt({ name: "AES-GCM", iv: fromBase64(entry.iv) }, kek, fromBase64(entry.wk));
        messageKey = await subtle.importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    } catch (error) {
        if (error instanceof CryptoError) throw error;
        throw new CryptoError("unwrap", "Could not unlock this message.");
    }

    // 3. Decrypt, with the header as associated data.
    try {
        const plain = await subtle.decrypt(
            { name: "AES-GCM", iv: fromBase64(envelope.iv), additionalData: encoder.encode(canonical(header)) },
            messageKey,
            fromBase64(envelope.ct)
        );
        // messageKey opens this one message only; a report hands it to moderators as proof.
        return { plaintext: JSON.parse(decoder.decode(plain)), header, messageKey: toBase64(raw) };
    } catch (error) {
        throw new CryptoError("decrypt", "Message could not be decrypted.");
    }
}

// ---- trust: safety numbers and key pinning -----------------------------------------------

function describeSide(uid, devices) {
    const lines = devices
        .map(d => `${d.deviceId}|${d.encPub}|${d.sigPub}`)
        .sort();
    return `${uid}\n${lines.join("\n")}`;
}

/**
 * 30 digits (six groups of five) both people can compare out loud. Identical for both
 * sides, and different if either side's set of devices or any key changes.
 */
export async function safetyNumber(myUid, myDevices, theirUid, theirDevices) {
    const sides = [describeSide(myUid, myDevices), describeSide(theirUid, theirDevices)].sort();
    const digest = new Uint8Array(await subtle.digest("SHA-256", encoder.encode(`campusloop/v1/safety\n${sides.join("\n--\n")}`)));
    const view = new DataView(digest.buffer);
    const groups = [];
    for (let i = 0; i < 6; i++) {
        groups.push(String(view.getUint32(i * 4) % 100000).padStart(5, "0"));
    }
    return groups.join(" ");
}

/**
 * Compare what we pinned for a contact with what the server returns now.
 *   status "new"        nothing pinned yet (first contact; pin it)
 *   status "same"       identical
 *   status "added"      only new devices appeared (show a notice)
 *   status "changed"    a known device id now has different keys (block sending until acknowledged)
 *   status "removed"    a pinned device is gone (informational)
 * @param {{[deviceId: string]: {encPub: string, sigPub: string}}|null} pinned
 * @param {{deviceId: string, encPub: string, sigPub: string}[]} current
 */
export function diffDevices(pinned, current) {
    if (!pinned || Object.keys(pinned).length === 0) {
        return { status: "new", added: current.map(d => d.deviceId), changed: [], removed: [] };
    }
    const seen = new Set();
    const added = [];
    const changed = [];
    for (const device of current) {
        seen.add(device.deviceId);
        const known = pinned[device.deviceId];
        if (!known) added.push(device.deviceId);
        else if (known.encPub !== device.encPub || known.sigPub !== device.sigPub) changed.push(device.deviceId);
    }
    const removed = Object.keys(pinned).filter(id => !seen.has(id));

    const status = changed.length ? "changed" : added.length ? "added" : removed.length ? "removed" : "same";
    return { status, added, changed, removed };
}
