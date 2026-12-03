import test from "node:test";
import assert from "node:assert/strict";
import {
    CryptoError, canonical, decryptMessage, diffDevices, encryptMessage, exportPublicKey,
    fromBase64, generateDeviceKeys, safetyNumber, toBase64
} from "../../wwwroot/js/chat/crypto.js";

const CONVERSATION = "11111111-1111-1111-1111-111111111111";

async function makeDevice(uid, deviceId) {
    const keys = await generateDeviceKeys();
    return {
        uid, deviceId, keys,
        encPub: await exportPublicKey(keys.enc.publicKey),
        sigPub: await exportPublicKey(keys.sig.publicKey)
    };
}

async function world() {
    return {
        alicePhone: await makeDevice("alice", "alice-phone"),
        aliceLaptop: await makeDevice("alice", "alice-laptop"),
        bob: await makeDevice("bob", "bob-1"),
        eve: await makeDevice("eve", "eve-1")
    };
}

const recipientsOf = (...devices) => devices.map(d => ({ deviceId: d.deviceId, encPub: d.encPub }));

function send(sender, devices, plaintext = { kind: "text", text: "hello" }, extra = {}) {
    return encryptMessage({
        plaintext,
        conversationId: CONVERSATION,
        clientMessageId: "msg-" + Math.random().toString(36).slice(2),
        senderUid: sender.uid,
        senderDeviceId: sender.deviceId,
        sigPrivateKey: sender.keys.sig.privateKey,
        recipients: recipientsOf(...devices),
        ...extra
    });
}

// What the receiver pins: sender device id -> signing key.
const resolverFor = (...devices) => async (uid, deviceId) =>
    devices.find(d => d.uid === uid && d.deviceId === deviceId)?.sigPub ?? null;

function open(envelope, receiver, resolver, expect) {
    return decryptMessage({
        envelope,
        deviceId: receiver.deviceId,
        encPrivateKey: receiver.keys.enc.privateKey,
        resolveSenderSigKey: resolver,
        expect
    });
}

async function rejectsWith(promise, code) {
    await assert.rejects(promise, error => {
        assert.ok(error instanceof CryptoError, `expected CryptoError, got ${error && error.name}: ${error && error.message}`);
        if (code) assert.equal(error.code, code);
        return true;
    });
}

const flipByte = b64 => {
    const bytes = fromBase64(b64);
    bytes[0] ^= 0x01;
    return toBase64(bytes);
};

// ---- round trips -------------------------------------------------------------------------

test("round trip: every wrapped device can read it, including the sender's own", async () => {
    const w = await world();
    const envelope = await send(w.alicePhone, [w.alicePhone, w.aliceLaptop, w.bob]);
    const resolver = resolverFor(w.alicePhone);

    for (const receiver of [w.alicePhone, w.aliceLaptop, w.bob]) {
        const { plaintext, header } = await open(envelope, receiver, resolver, { conversationId: CONVERSATION, senderUid: "alice" });
        assert.deepEqual(plaintext, { kind: "text", text: "hello" });
        assert.equal(header.senderUid, "alice");
    }
});

test("round trip survives JSON transport and unicode", async () => {
    const w = await world();
    const text = "héllo 👋 日本語 \u0000 end";
    const envelope = await send(w.bob, [w.bob, w.alicePhone], { kind: "text", text });
    const wire = JSON.stringify(envelope);
    const { plaintext } = await open(wire, w.alicePhone, resolverFor(w.bob));
    assert.equal(plaintext.text, text);
});

test("4000-character messages work and longer ones are refused before encrypting", async () => {
    const w = await world();
    const ok = await send(w.bob, [w.bob], { kind: "text", text: "x".repeat(4000) });
    assert.equal((await open(ok, w.bob, resolverFor(w.bob))).plaintext.text.length, 4000);
    await rejectsWith(send(w.bob, [w.bob], { kind: "text", text: "x".repeat(4001) }), "too-long");
});

test("encrypting needs at least one recipient", async () => {
    const w = await world();
    await rejectsWith(send(w.bob, []), "recipients");
});

// ---- who can read it ---------------------------------------------------------------------

test("a device that was not wrapped for cannot read it", async () => {
    const w = await world();
    const envelope = await send(w.alicePhone, [w.alicePhone, w.bob]);
    await rejectsWith(open(envelope, w.eve, resolverFor(w.alicePhone)), "no-key");
    // Even when an outsider pretends to be a listed device, their private key cannot unwrap it.
    const impostor = { ...w.eve, deviceId: "bob-1" };
    await rejectsWith(open(envelope, impostor, resolverFor(w.alicePhone)), "unwrap");
});

test("a device cannot unwrap another device's key entry", async () => {
    const w = await world();
    const envelope = await send(w.alicePhone, [w.alicePhone, w.bob]);
    // Swap the entries: bob's device id now points at alice's wrapped key.
    const swapped = structuredClone(envelope);
    const [first, second] = swapped.keys;
    swapped.keys = [{ ...first, deviceId: second.deviceId }, { ...second, deviceId: first.deviceId }];
    // Signature covers the key list, so this is caught at verification.
    await rejectsWith(open(swapped, w.bob, resolverFor(w.alicePhone)), "signature");
});

test("every message uses fresh keys: same plaintext, different everything", async () => {
    const w = await world();
    const a = await send(w.bob, [w.alicePhone], { kind: "text", text: "same" }, { clientMessageId: "m1" });
    const b = await send(w.bob, [w.alicePhone], { kind: "text", text: "same" }, { clientMessageId: "m1" });
    assert.notEqual(a.ct, b.ct);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.epk, b.epk);
    assert.notEqual(a.keys[0].wk, b.keys[0].wk);
});

test("the envelope never contains the plaintext", async () => {
    const w = await world();
    const secret = "meet-at-the-library-3pm";
    const envelope = await send(w.bob, [w.alicePhone], { kind: "text", text: secret });
    assert.ok(!JSON.stringify(envelope).includes(secret));
    assert.ok(!Buffer.from(envelope.ct, "base64").toString("latin1").includes(secret));
});

// ---- tampering ---------------------------------------------------------------------------

test("changing any byte of iv, ct, epk or sig makes the message fail", async () => {
    const w = await world();
    const envelope = await send(w.bob, [w.alicePhone]);
    const resolver = resolverFor(w.bob);
    for (const field of ["iv", "ct", "epk", "sig"]) {
        const tampered = { ...envelope, [field]: flipByte(envelope[field]) };
        await assert.rejects(open(tampered, w.alicePhone, resolver), CryptoError, `tampering with ${field} was accepted`);
    }
});

test("changing a wrapped key or its iv makes the message fail", async () => {
    const w = await world();
    const envelope = await send(w.bob, [w.alicePhone]);
    for (const field of ["iv", "wk"]) {
        const tampered = structuredClone(envelope);
        tampered.keys[0][field] = flipByte(tampered.keys[0][field]);
        await assert.rejects(open(tampered, w.alicePhone, resolverFor(w.bob)), CryptoError);
    }
});

test("changing any header field makes the message fail", async () => {
    const w = await world();
    const envelope = await send(w.bob, [w.alicePhone]);
    const mutations = {
        conversationId: "22222222-2222-2222-2222-222222222222",
        clientMessageId: "other-id",
        senderUid: "alice",
        senderDeviceId: "bob-2",
        sentAt: "2020-01-01T00:00:00.000Z",
        v: 2
    };
    for (const [field, value] of Object.entries(mutations)) {
        const tampered = structuredClone(envelope);
        tampered.header[field] = value;
        await assert.rejects(open(tampered, w.alicePhone, resolverFor(w.bob, { uid: "alice", deviceId: "bob-2", sigPub: w.bob.sigPub })), CryptoError, `header.${field}`);
    }
});

test("adding or removing a key entry invalidates the signature", async () => {
    const w = await world();
    const envelope = await send(w.bob, [w.alicePhone, w.bob]);
    const removed = structuredClone(envelope);
    removed.keys.pop();
    await rejectsWith(open(removed, w.alicePhone, resolverFor(w.bob)), "signature");

    const added = structuredClone(envelope);
    added.keys.push({ ...added.keys[0], deviceId: "extra" });
    await rejectsWith(open(added, w.alicePhone, resolverFor(w.bob)), "signature");
});

test("malformed envelopes are rejected cleanly", async () => {
    const w = await world();
    const resolver = resolverFor(w.bob);
    await rejectsWith(open("not json", w.bob, resolver), "format");
    await rejectsWith(open({}, w.bob, resolver), "format");
    await rejectsWith(open({ header: {}, keys: "x", iv: "", ct: "", epk: "", sig: "" }, w.bob, resolver), "format");
    await rejectsWith(open(null, w.bob, resolver), "format");
});

// ---- authenticity ------------------------------------------------------------------------

test("a signature from a different device is rejected", async () => {
    const w = await world();
    // Eve signs a message that claims to be from Bob.
    const forged = await encryptMessage({
        plaintext: { kind: "text", text: "pay me" },
        conversationId: CONVERSATION,
        clientMessageId: "forged-1",
        senderUid: "bob",
        senderDeviceId: "bob-1",
        sigPrivateKey: w.eve.keys.sig.privateKey,
        recipients: recipientsOf(w.alicePhone)
    });
    await rejectsWith(open(forged, w.alicePhone, resolverFor(w.bob)), "signature");
});

test("messages from unpinned senders are rejected", async () => {
    const w = await world();
    const envelope = await send(w.eve, [w.alicePhone]);
    await rejectsWith(open(envelope, w.alicePhone, resolverFor(w.bob)), "unknown-sender");
});

test("a message moved into another conversation, or re-attributed, is rejected", async () => {
    const w = await world();
    const envelope = await send(w.bob, [w.alicePhone]);
    const resolver = resolverFor(w.bob);
    await rejectsWith(open(envelope, w.alicePhone, resolver, { conversationId: "99999999-9999-9999-9999-999999999999" }), "context");
    await rejectsWith(open(envelope, w.alicePhone, resolver, { senderUid: "carol" }), "context");
});

test("private keys cannot be exported", async () => {
    const w = await world();
    await assert.rejects(crypto.subtle.exportKey("pkcs8", w.bob.keys.enc.privateKey));
    await assert.rejects(crypto.subtle.exportKey("pkcs8", w.bob.keys.sig.privateKey));
    assert.equal(w.bob.keys.enc.privateKey.extractable, false);
    assert.equal(w.bob.keys.sig.privateKey.extractable, false);
});

test("public keys are 65-byte uncompressed P-256 points and bad ones are refused", async () => {
    const w = await world();
    assert.equal(fromBase64(w.bob.encPub).length, 65);
    await rejectsWith(encryptMessage({
        plaintext: { kind: "text", text: "x" }, conversationId: CONVERSATION, clientMessageId: "m",
        senderUid: "bob", senderDeviceId: "bob-1", sigPrivateKey: w.bob.keys.sig.privateKey,
        recipients: [{ deviceId: "x", encPub: toBase64(new Uint8Array(65)) }]
    }), "format");
});

// ---- canonical json ----------------------------------------------------------------------

test("canonical() is order independent and nests", () => {
    assert.equal(canonical({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }),
        canonical({ a: { c: null, d: [2, { y: 2, z: 1 }] }, b: 1 }));
    assert.notEqual(canonical({ a: 1 }), canonical({ a: "1" }));
});

// ---- safety numbers ----------------------------------------------------------------------

const asPublic = d => ({ deviceId: d.deviceId, encPub: d.encPub, sigPub: d.sigPub });

test("safety number: six groups of five digits, identical for both people", async () => {
    const w = await world();
    const mine = [asPublic(w.alicePhone), asPublic(w.aliceLaptop)];
    const theirs = [asPublic(w.bob)];
    const a = await safetyNumber("alice", mine, "bob", theirs);
    const b = await safetyNumber("bob", theirs, "alice", mine);
    assert.match(a, /^\d{5}( \d{5}){5}$/);
    assert.equal(a, b);
});

test("safety number does not depend on device order", async () => {
    const w = await world();
    const one = await safetyNumber("alice", [asPublic(w.alicePhone), asPublic(w.aliceLaptop)], "bob", [asPublic(w.bob)]);
    const two = await safetyNumber("alice", [asPublic(w.aliceLaptop), asPublic(w.alicePhone)], "bob", [asPublic(w.bob)]);
    assert.equal(one, two);
});

test("safety number changes when a key changes, a device is added, or the people differ", async () => {
    const w = await world();
    const base = await safetyNumber("alice", [asPublic(w.alicePhone)], "bob", [asPublic(w.bob)]);

    const rekeyed = { ...asPublic(w.bob), sigPub: (await makeDevice("bob", "bob-1")).sigPub };
    assert.notEqual(base, await safetyNumber("alice", [asPublic(w.alicePhone)], "bob", [rekeyed]));

    const rekeyedEnc = { ...asPublic(w.bob), encPub: (await makeDevice("bob", "bob-1")).encPub };
    assert.notEqual(base, await safetyNumber("alice", [asPublic(w.alicePhone)], "bob", [rekeyedEnc]));

    assert.notEqual(base, await safetyNumber("alice", [asPublic(w.alicePhone), asPublic(w.aliceLaptop)], "bob", [asPublic(w.bob)]));
    assert.notEqual(base, await safetyNumber("alice", [asPublic(w.alicePhone)], "carol", [asPublic(w.bob)]));
});

// ---- key pinning -------------------------------------------------------------------------

test("diffDevices: new, same, added, changed, removed", async () => {
    const w = await world();
    const bob = asPublic(w.bob);
    const pinned = { [bob.deviceId]: { encPub: bob.encPub, sigPub: bob.sigPub } };

    assert.equal(diffDevices(null, [bob]).status, "new");
    assert.equal(diffDevices({}, [bob]).status, "new");
    assert.equal(diffDevices(pinned, [bob]).status, "same");

    const second = asPublic(await makeDevice("bob", "bob-2"));
    const added = diffDevices(pinned, [bob, second]);
    assert.equal(added.status, "added");
    assert.deepEqual(added.added, ["bob-2"]);

    const changed = diffDevices(pinned, [{ ...bob, sigPub: second.sigPub }]);
    assert.equal(changed.status, "changed");
    assert.deepEqual(changed.changed, ["bob-1"]);

    const removed = diffDevices(pinned, [second]);
    assert.equal(removed.status, "added"); // new device appeared as well
    assert.deepEqual(removed.removed, ["bob-1"]);
    assert.equal(diffDevices(pinned, []).status, "removed");
});

test("changed outranks added and removed (a swapped key must block sending)", async () => {
    const w = await world();
    const bob = asPublic(w.bob);
    const pinned = {
        [bob.deviceId]: { encPub: bob.encPub, sigPub: bob.sigPub },
        gone: { encPub: bob.encPub, sigPub: bob.sigPub }
    };
    const other = asPublic(await makeDevice("bob", "bob-9"));
    const result = diffDevices(pinned, [{ ...bob, sigPub: other.sigPub }, other]);
    assert.equal(result.status, "changed");
});

test("decrypt hands back the per-message key, which opens that message and nothing else", async () => {
    const w = await world();
    const first = await send(w.alicePhone, [w.alicePhone, w.bob], { kind: "text", text: "evidence" });
    const second = await send(w.alicePhone, [w.alicePhone, w.bob], { kind: "text", text: "other" });
    const { messageKey } = await open(first, w.bob, resolverFor(w.alicePhone));

    const key = await crypto.subtle.importKey("raw", fromBase64(messageKey), "AES-GCM", false, ["decrypt"]);
    const openWith = envelope => crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(envelope.iv), additionalData: new TextEncoder().encode(canonical(envelope.header)) },
        key, fromBase64(envelope.ct));

    assert.deepEqual(JSON.parse(new TextDecoder().decode(await openWith(first))), { kind: "text", text: "evidence" });
    await assert.rejects(openWith(second));
});
