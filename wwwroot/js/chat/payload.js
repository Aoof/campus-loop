// Structured messages (offers and meetups). They travel inside the same encrypted envelope as text:
// the plaintext is {kind, ...fields}. Pure functions, no DOM, so they are tested under node.

export const MAX_NOTE_CHARS = 200;
export const MAX_PLACE_CHARS = 80;
export const MAX_OFFER = 10000;

const WHEN_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function cleanNote(value) {
    return typeof value === "string" ? value.trim().slice(0, MAX_NOTE_CHARS) : "";
}

function whenToDate(when) {
    if (typeof when !== "string" || !WHEN_PATTERN.test(when)) return null;
    const date = new Date(when);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** Validates the offer form. `amount` is whatever the person typed. */
export function buildOffer(amount, note) {
    const typed = String(amount ?? "").replace(/^\s*\$/, "").trim();
    const value = typed ? Number(typed) : NaN;
    if (!Number.isFinite(value) || value <= 0) return { ok: false, error: "Enter an amount greater than zero." };
    if (value > MAX_OFFER) return { ok: false, error: `Offers can be up to $${MAX_OFFER.toLocaleString("en-US")}.` };
    const payload = { kind: "offer", amount: Math.round(value * 100) / 100 };
    const text = cleanNote(note);
    if (text) payload.note = text;
    return { ok: true, payload };
}

/** Validates the meetup form. `when` is a datetime-local value such as "2026-12-05T15:00". */
export function buildMeetup(place, when, note, now = new Date()) {
    const where = typeof place === "string" ? place.trim() : "";
    if (!where) return { ok: false, error: "Say where you'd like to meet." };
    if (where.length > MAX_PLACE_CHARS) return { ok: false, error: `Keep the place under ${MAX_PLACE_CHARS} characters.` };
    const date = whenToDate(when);
    if (!date) return { ok: false, error: "Pick a day and time." };
    if (date.getTime() < now.getTime() - 60 * 1000) return { ok: false, error: "Pick a time that hasn't passed." };
    const payload = { kind: "meetup", place: where, when };
    const text = cleanNote(note);
    if (text) payload.note = text;
    return { ok: true, payload };
}

/**
 * Checks decrypted plaintext from the other side. Returns a clean payload or null.
 * Never trusts shapes or lengths: the sender could be running any code.
 */
export function normalizePayload(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.kind === "text") return typeof raw.text === "string" ? { kind: "text", text: raw.text } : null;
    if (raw.kind === "offer") {
        if (typeof raw.amount !== "number" || !Number.isFinite(raw.amount) || raw.amount <= 0 || raw.amount > MAX_OFFER) return null;
        const payload = { kind: "offer", amount: Math.round(raw.amount * 100) / 100 };
        const note = cleanNote(raw.note);
        if (note) payload.note = note;
        return payload;
    }
    if (raw.kind === "meetup") {
        if (typeof raw.place !== "string" || !raw.place.trim() || raw.place.length > MAX_PLACE_CHARS) return null;
        if (!whenToDate(raw.when)) return null;
        const payload = { kind: "meetup", place: raw.place.trim(), when: raw.when };
        const note = cleanNote(raw.note);
        if (note) payload.note = note;
        return payload;
    }
    return null;
}

export function formatMoney(amount, locale) {
    return amount.toLocaleString(locale, { style: "currency", currency: "USD" });
}

export function formatWhen(when, locale) {
    const date = whenToDate(when);
    if (!date) return "";
    return date.toLocaleString(locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Plain-text form, used for the conversation list, search and screen readers. */
export function payloadText(payload, locale) {
    if (payload.kind === "offer") return `Offer: ${formatMoney(payload.amount, locale)}`;
    if (payload.kind === "meetup") return `Meetup: ${payload.place}, ${formatWhen(payload.when, locale)}`;
    return payload.text;
}

/** What a card bubble shows. null for plain text. */
export function cardFor(payload, locale) {
    if (payload.kind === "offer") {
        return { kind: "offer", title: "Offer", main: formatMoney(payload.amount, locale), detail: "", note: payload.note || "" };
    }
    if (payload.kind === "meetup") {
        return { kind: "meetup", title: "Meetup", main: payload.place, detail: formatWhen(payload.when, locale), note: payload.note || "" };
    }
    return null;
}
