// Browser storage for chat keys (IndexedDB). Private keys are stored as non-extractable
// CryptoKey objects: this page's scripts can use them but can never export the raw bytes.
import { diffDevices, exportPublicKey, generateDeviceKeys } from "./crypto.js";

const DB_NAME = "campusloop-chat";
const DB_VERSION = 1;
const DEVICES = "devices";   // key: uid -> { uid, deviceId, enc, sig, encPub, sigPub, createdAt }
const PINS = "pins";         // key: `${ownerUid}:${contactUid}` -> { devices: { [deviceId]: { encPub, sigPub } } }
const VERIFIED = "verified"; // key: `${ownerUid}:${contactUid}` -> { safetyNumber }

function openDatabase() {
    return new Promise(function (resolve, reject) {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = function () {
            const db = request.result;
            for (const name of [DEVICES, PINS, VERIFIED]) {
                if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
            }
        };
        request.onsuccess = function () { resolve(request.result); };
        request.onerror = function () { reject(request.error); };
    });
}

async function run(store, mode, action) {
    const db = await openDatabase();
    try {
        return await new Promise(function (resolve, reject) {
            const transaction = db.transaction(store, mode);
            const request = action(transaction.objectStore(store));
            transaction.oncomplete = function () { resolve(request ? request.result : undefined); };
            transaction.onerror = function () { reject(transaction.error); };
            transaction.onabort = function () { reject(transaction.error); };
        });
    } finally {
        db.close();
    }
}

const get = (store, key) => run(store, "readonly", s => s.get(key));
const put = (store, key, value) => run(store, "readwrite", s => s.put(value, key));
const del = (store, key) => run(store, "readwrite", s => s.delete(key));

function randomDeviceId() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

// ---- this browser's device ---------------------------------------------------------------

export async function getDevice(uid) {
    return (await get(DEVICES, uid)) || null;
}

// Creates this browser's keys the first time, then keeps returning the same ones.
export async function getOrCreateDevice(uid) {
    const existing = await getDevice(uid);
    if (existing) return existing;

    const keys = await generateDeviceKeys();
    const device = {
        uid,
        deviceId: randomDeviceId(),
        enc: keys.enc,
        sig: keys.sig,
        encPub: await exportPublicKey(keys.enc.publicKey),
        sigPub: await exportPublicKey(keys.sig.publicKey),
        createdAt: new Date().toISOString()
    };
    await put(DEVICES, uid, device);
    return device;
}

export async function deleteDevice(uid) {
    await del(DEVICES, uid);
}

// ---- pinned contact keys (trust on first use) --------------------------------------------

export async function checkContact(ownerUid, contactUid, currentDevices) {
    const record = await get(PINS, `${ownerUid}:${contactUid}`);
    return diffDevices(record ? record.devices : null, currentDevices);
}

// Pin what we see now. Call for first contact, for new devices, and after the user acknowledges a change.
// Devices that disappeared stay pinned so their old messages still verify.
export async function pinContact(ownerUid, contactUid, currentDevices) {
    const record = await get(PINS, `${ownerUid}:${contactUid}`);
    const devices = { ...(record ? record.devices : {}) };
    for (const device of currentDevices) {
        devices[device.deviceId] = { encPub: device.encPub, sigPub: device.sigPub };
    }
    await put(PINS, `${ownerUid}:${contactUid}`, { devices });
}

export async function getPinnedSigKey(ownerUid, contactUid, deviceId) {
    const record = await get(PINS, `${ownerUid}:${contactUid}`);
    const device = record && record.devices[deviceId];
    return device ? device.sigPub : null;
}

// ---- verified safety numbers -------------------------------------------------------------

export async function markVerified(ownerUid, contactUid, safetyNumber) {
    await put(VERIFIED, `${ownerUid}:${contactUid}`, { safetyNumber });
}

// Verified only while the number still matches; any key change silently un-verifies.
export async function isVerified(ownerUid, contactUid, currentSafetyNumber) {
    const record = await get(VERIFIED, `${ownerUid}:${contactUid}`);
    return Boolean(record) && record.safetyNumber === currentSafetyNumber;
}

// ---- sign-out ----------------------------------------------------------------------------

// Removes this user's keys and everything pinned for them from this browser.
export async function wipeUser(uid) {
    await del(DEVICES, uid);
    for (const store of [PINS, VERIFIED]) {
        const db = await openDatabase();
        try {
            await new Promise(function (resolve, reject) {
                const transaction = db.transaction(store, "readwrite");
                const objectStore = transaction.objectStore(store);
                const cursorRequest = objectStore.openCursor();
                cursorRequest.onsuccess = function () {
                    const cursor = cursorRequest.result;
                    if (!cursor) return;
                    if (String(cursor.key).startsWith(`${uid}:`)) cursor.delete();
                    cursor.continue();
                };
                transaction.oncomplete = resolve;
                transaction.onerror = function () { reject(transaction.error); };
            });
        } finally {
            db.close();
        }
    }
}
