// Ties this browser's keys, the server's device lists and the pinned (trusted) keys together.
// The UI only sees plaintext results and trust state; it never handles keys itself.
import { CryptoError, decryptMessage, encryptMessage, safetyNumber } from "./crypto.js";
import { getConversationDevices } from "./api.js";
import { normalizePayload, payloadText } from "./payload.js";
import { checkContact, getPinnedSigKey, isVerified, markVerified, pinContact } from "./keystore.js";

const REFRESH_AFTER_UNKNOWN_MS = 10000;

export class ChatClient {
    /**
     * @param {string} uid      the signed-in user
     * @param {object} device   this browser's device from keystore (deviceId, enc, sig, encPub, sigPub)
     */
    constructor(uid, device) {
        this.uid = uid;
        this.device = device;
        this.trust = new Map();     // conversationId -> { mine, theirs, otherUid, contactChanged, ownChanged, fetchedAt }
        this.plaintexts = new Map(); // `${conversationId}:${seq}` -> decrypt result
    }

    trustFor(conversationId) {
        return this.trust.get(conversationId) || null;
    }

    /**
     * Fetches both people's active devices and compares them with what this browser pinned.
     * New devices are pinned (trust on first use) and reported as notices; a key that changed
     * for a known device is NOT pinned, and sending stays blocked until acceptKeys().
     * @returns {Promise<{mine, theirs, contactChanged, ownChanged, notices: string[]}>}
     */
    async refreshDevices(conversation) {
        const list = await getConversationDevices(conversation.id);
        const otherUid = conversation.otherUid;
        let mine = list.filter(d => d.uid === this.uid);
        const theirs = list.filter(d => d.uid === otherUid);
        if (!mine.some(d => d.deviceId === this.device.deviceId)) {
            mine = [...mine, { uid: this.uid, deviceId: this.device.deviceId, encPub: this.device.encPub, sigPub: this.device.sigPub }];
        }

        const notices = [];
        const theirDiff = await checkContact(this.uid, otherUid, theirs);
        if (theirDiff.status === "new" || theirDiff.status === "added" || theirDiff.status === "removed") {
            await pinContact(this.uid, otherUid, theirs);
            if (theirDiff.status === "added") notices.push("contact-device");
        }
        const ownDiff = await checkContact(this.uid, this.uid, mine);
        if (ownDiff.status === "new" || ownDiff.status === "added" || ownDiff.status === "removed") {
            await pinContact(this.uid, this.uid, mine);
            const others = ownDiff.added.filter(id => id !== this.device.deviceId);
            if (ownDiff.status === "added" && others.length) notices.push("own-device");
        }
        if (theirDiff.status === "changed") notices.push("contact-changed");

        const info = {
            otherUid,
            mine,
            theirs,
            contactChanged: theirDiff.status === "changed",
            ownChanged: ownDiff.status === "changed",
            notices,
            fetchedAt: Date.now()
        };
        this.trust.set(conversation.id, info);
        return info;
    }

    // The user looked at the safety number and accepted the new keys.
    async acceptKeys(conversation) {
        const info = this.trust.get(conversation.id) || await this.refreshDevices(conversation);
        await pinContact(this.uid, conversation.otherUid, info.theirs);
        await pinContact(this.uid, this.uid, info.mine);
        // Messages that failed against the old pins may verify now.
        for (const key of [...this.plaintexts.keys()]) {
            if (key.startsWith(`${conversation.id}:`) && !this.plaintexts.get(key).ok) this.plaintexts.delete(key);
        }
        return this.refreshDevices(conversation);
    }

    async safety(conversation) {
        const info = this.trust.get(conversation.id) || await this.refreshDevices(conversation);
        const number = await safetyNumber(this.uid, info.mine, conversation.otherUid, info.theirs);
        const verified = await isVerified(this.uid, conversation.otherUid, number);
        return { number, verified, info };
    }

    async markVerified(conversation, number) {
        await markVerified(this.uid, conversation.otherUid, number);
    }

    // Why sending is impossible right now, or null.
    sendBlocker(conversationId) {
        const info = this.trust.get(conversationId);
        if (!info) return "loading";
        if (info.contactChanged || info.ownChanged) return "changed";
        if (info.theirs.length === 0) return "no-devices";
        return null;
    }

    /** `content` is a string (plain text) or a payload object from payload.js (offer, meetup). */
    async encrypt(conversation, clientMessageId, content) {
        const info = this.trust.get(conversation.id) || await this.refreshDevices(conversation);
        const envelope = await encryptMessage({
            plaintext: typeof content === "string" ? { kind: "text", text: content } : content,
            conversationId: conversation.id,
            clientMessageId,
            senderUid: this.uid,
            senderDeviceId: this.device.deviceId,
            sigPrivateKey: this.device.sig.privateKey,
            recipients: [...info.mine, ...info.theirs]
        });
        return JSON.stringify(envelope);
    }

    // Our own sends are known in plain text already; skip decrypting the echo.
    remember(conversationId, seq, text, payload = null) {
        this.plaintexts.set(`${conversationId}:${seq}`, { ok: true, text, payload, messageKey: null, status: "ok" });
    }

    cached(conversationId, seq) {
        return this.plaintexts.get(`${conversationId}:${seq}`) || null;
    }

    /**
     * @returns {Promise<{ok: true, text: string, status: "ok", messageKey: string|null}
     *                 | {ok: false, status: "missing"|"invalid", text: null}>}
     */
    async decrypt(conversation, message) {
        const key = `${conversation.id}:${message.seq}`;
        const known = this.plaintexts.get(key);
        if (known) return known;

        let result;
        try {
            result = await this.open(conversation, message);
        } catch (error) {
            const code = error instanceof CryptoError ? error.code : "error";
            if (code === "unknown-sender" && this.mayRefresh(conversation.id)) {
                // A device we haven't pinned yet (they just signed in somewhere new). Look again once.
                try {
                    await this.refreshDevices(conversation);
                    result = await this.open(conversation, message);
                } catch (retryError) {
                    result = failure(retryError instanceof CryptoError ? retryError.code : "error");
                }
            } else {
                result = failure(code);
            }
        }
        // An unknown sender may become known after the next device refresh, so don't remember that failure.
        if (result.code !== "unknown-sender") this.plaintexts.set(key, result);
        return result;
    }

    mayRefresh(conversationId) {
        const info = this.trust.get(conversationId);
        return !info || Date.now() - info.fetchedAt > REFRESH_AFTER_UNKNOWN_MS;
    }

    async open(conversation, message) {
        const { plaintext, messageKey } = await decryptMessage({
            envelope: message.envelope,
            deviceId: this.device.deviceId,
            encPrivateKey: this.device.enc.privateKey,
            resolveSenderSigKey: async (uid, deviceId) => {
                if (uid === this.uid && deviceId === this.device.deviceId) return this.device.sigPub;
                return getPinnedSigKey(this.uid, uid, deviceId);
            },
            expect: { conversationId: conversation.id, senderUid: message.senderUid }
        });
        const payload = normalizePayload(plaintext);
        const text = payload ? payloadText(payload) : "This message type isn't supported yet. Reload the page to update.";
        return { ok: true, status: "ok", text, payload: payload && payload.kind !== "text" ? payload : null, messageKey };
    }
}

function failure(code) {
    // "no-key": sent before this browser registered. Anything else failed verification.
    return { ok: false, status: code === "no-key" ? "missing" : "invalid", text: null, code };
}
