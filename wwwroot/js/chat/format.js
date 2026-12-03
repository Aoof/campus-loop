// Display helpers for the Messages page. Pure functions (no DOM, no network) so they run under `node --test`.

export const GROUP_GAP_MS = 5 * 60 * 1000;
export const COUNTER_AFTER = 3500;

const DAY_MS = 24 * 60 * 60 * 1000;

// The server stores UTC but SQLite drops the kind, so some timestamps arrive without a zone.
export function parseServerDate(value) {
    if (value instanceof Date) return value;
    if (typeof value !== "string" || !value) return new Date(NaN);
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
    return new Date(hasZone ? value : `${value}Z`);
}

function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function daysBetween(a, b) {
    return Math.round((startOfDay(b) - startOfDay(a)) / DAY_MS);
}

export function initials(name) {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return "?";
    const first = words[0][0];
    const last = words.length > 1 ? words[words.length - 1][0] : "";
    return (first + last).toUpperCase();
}

// "Sam Kim" -> "Sam K." (enough to recognise someone without showing a full name everywhere).
export function shortName(name) {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return "Student";
    if (words.length === 1) return words[0];
    return `${words[0]} ${words[words.length - 1][0].toUpperCase()}.`;
}

export function firstName(name) {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    return words[0] || "the other student";
}

export function timeLabel(date, locale) {
    return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

// Conversation list: "now", "5m", "3h", then "Tue", then "Mar 4".
export function relativeTime(date, now, locale) {
    const diff = now - date;
    if (diff < 60 * 1000) return "now";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)}m`;
    const days = daysBetween(date, now);
    if (days === 0) return `${Math.floor(diff / 3600000)}h`;
    if (days < 7) return date.toLocaleDateString(locale, { weekday: "short" });
    return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

// Thread day separators.
export function dayLabel(date, now, locale) {
    const days = daysBetween(date, now);
    if (days === 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 7) return date.toLocaleDateString(locale, { weekday: "long" });
    const sameYear = date.getFullYear() === now.getFullYear();
    return date.toLocaleDateString(locale, sameYear
        ? { weekday: "long", month: "short", day: "numeric" }
        : { year: "numeric", month: "short", day: "numeric" });
}

export function dayKey(date) {
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/**
 * Marks where sender groups start and end. A group is consecutive messages from one sender,
 * on the same day, each within GROUP_GAP_MS of the previous one.
 * @param {{senderUid: string, at: Date}[]} messages  in display order
 * @returns {{groupStart: boolean, groupEnd: boolean, newDay: boolean}[]}
 */
export function groupMessages(messages, gapMs = GROUP_GAP_MS) {
    const result = messages.map(() => ({ groupStart: false, groupEnd: false, newDay: false }));
    for (let i = 0; i < messages.length; i++) {
        const previous = messages[i - 1];
        const current = messages[i];
        const newDay = !previous || dayKey(previous.at) !== dayKey(current.at);
        const joins = !newDay && previous.senderUid === current.senderUid && current.at - previous.at <= gapMs;
        result[i].newDay = newDay;
        result[i].groupStart = !joins;
        if (i > 0 && !joins) result[i - 1].groupEnd = true;
    }
    if (messages.length) result[messages.length - 1].groupEnd = true;
    return result;
}

export function quickReplies(role) {
    return role === "Seller"
        ? ["Yes, it's still available.", "When are you free to meet on campus?", "Sorry, it's been sold."]
        : ["Is this still available?", "Can we meet on campus?", "Would you take a lower price?"];
}

// null until the message gets long; then "3,612 / 4,000".
export function counterText(length, max, locale) {
    if (length < COUNTER_AFTER) return null;
    const format = n => n.toLocaleString(locale);
    return { text: `${format(length)} / ${format(max)}`, over: length > max };
}

export function previewText(conversation) {
    const preview = conversation.preview;
    if (!preview) return "No messages yet";
    const text = preview.text.replace(/\s+/g, " ").trim();
    return preview.mine ? `You: ${text}` : text;
}

export function matchesSearch(conversation, term) {
    if (!term) return true;
    const needle = term.trim().toLowerCase();
    return [conversation.name, conversation.bookTitle, conversation.preview && conversation.preview.text]
        .some(value => String(value || "").toLowerCase().includes(needle));
}

export function newClientMessageId() {
    return globalThis.crypto.randomUUID();
}

