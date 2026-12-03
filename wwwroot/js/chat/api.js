import { apiFetch } from "../session.js";
import { deleteDevice, getOrCreateDevice } from "./keystore.js";

async function readError(response) {
    try {
        const body = await response.json();
        if (body && body.message) return body.message;
    } catch (error) { }
    return `Request failed (HTTP ${response.status}).`;
}

async function register(device) {
    return apiFetch("/api/chat/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: device.deviceId, encPub: device.encPub, sigPub: device.sigPub })
    });
}

// Makes sure this browser has keys and the server knows their public halves.
// If the server says this device was removed (e.g. from another browser), start over with new keys.
export async function ensureRegisteredDevice(uid) {
    let device = await getOrCreateDevice(uid);
    let response = await register(device);

    if (response.status === 409) {
        const message = await readError(response.clone());
        // Only regenerate when our local keys are stale; "too many browsers" is a different problem.
        if (/removed|already registered/i.test(message)) {
            await deleteDevice(uid);
            device = await getOrCreateDevice(uid);
            response = await register(device);
        }
    }
    if (!response.ok) throw new Error(await readError(response));
    return device;
}

export async function removeDevice(deviceId) {
    const response = await apiFetch(`/api/chat/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
    if (!response.ok && response.status !== 404) throw new Error(await readError(response));
}

export async function getConversationDevices(conversationId) {
    const response = await apiFetch(`/api/chat/conversations/${encodeURIComponent(conversationId)}/devices`);
    if (!response.ok) throw new Error(await readError(response));
    return response.json();
}

async function json(response) {
    if (!response.ok) {
        const error = new Error(await readError(response));
        error.status = response.status;
        throw error;
    }
    return response.status === 204 ? null : response.json();
}

function post(url, body) {
    return apiFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
}

export async function listConversations() {
    return json(await apiFetch("/api/chat/conversations"));
}

// Get-or-create the caller's conversation about a listing. Resolves with { id }.
export async function openConversation(bookId) {
    return json(await post("/api/chat/conversations", { bookId }));
}

export async function getMessages(conversationId, beforeSeq, limit) {
    const params = new URLSearchParams();
    if (beforeSeq) params.set("beforeSeq", String(beforeSeq));
    if (limit) params.set("limit", String(limit));
    const query = params.toString();
    return json(await apiFetch(`/api/chat/conversations/${encodeURIComponent(conversationId)}/messages${query ? `?${query}` : ""}`));
}

export async function blockUser(uid) {
    return json(await post("/api/chat/blocks", { uid }));
}

export async function reportConversation(conversationId, reason, evidence) {
    return json(await post("/api/chat/reports", { conversationId, reason, evidence }));
}
