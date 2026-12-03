import assert from "node:assert/strict";
import test from "node:test";
import { buildMeetup, buildOffer, cardFor, normalizePayload, payloadText } from "../../wwwroot/js/chat/payload.js";

const NOW = new Date("2026-12-02T12:00:00");

test("buildOffer accepts dollars, trims the note and rounds to cents", () => {
    const result = buildOffer(" $20.456 ", "  can do cash  ");
    assert.equal(result.ok, true);
    assert.deepEqual(result.payload, { kind: "offer", amount: 20.46, note: "can do cash" });
});

test("buildOffer rejects empty, zero, negative, text and huge amounts", () => {
    for (const bad of ["", "   ", "0", "-5", "abc", "1e9", "10000.01", null, undefined]) {
        assert.equal(buildOffer(bad, "").ok, false, String(bad));
    }
    assert.equal(buildOffer("10000", "").ok, true);
});

test("buildMeetup validates place and a future datetime-local value", () => {
    assert.deepEqual(buildMeetup(" Library steps ", "2026-12-05T15:00", "", NOW).payload,
        { kind: "meetup", place: "Library steps", when: "2026-12-05T15:00" });
    assert.equal(buildMeetup("", "2026-12-05T15:00", "", NOW).ok, false);
    assert.equal(buildMeetup("x".repeat(81), "2026-12-05T15:00", "", NOW).ok, false);
    assert.equal(buildMeetup("Library", "", "", NOW).ok, false);
    assert.equal(buildMeetup("Library", "tomorrow", "", NOW).ok, false);
    assert.equal(buildMeetup("Library", "2026-12-01T09:00", "", NOW).ok, false);
});

test("normalizePayload keeps good payloads and drops anything malformed", () => {
    assert.deepEqual(normalizePayload({ kind: "text", text: "hi" }), { kind: "text", text: "hi" });
    assert.deepEqual(normalizePayload({ kind: "offer", amount: 12.5, extra: "ignored" }), { kind: "offer", amount: 12.5 });
    assert.equal(normalizePayload({ kind: "offer", amount: "12" }), null);
    assert.equal(normalizePayload({ kind: "offer", amount: -1 }), null);
    assert.equal(normalizePayload({ kind: "offer", amount: Infinity }), null);
    assert.equal(normalizePayload({ kind: "offer", amount: 1e9 }), null);
    assert.equal(normalizePayload({ kind: "meetup", place: "A", when: "soon" }), null);
    assert.equal(normalizePayload({ kind: "meetup", place: "  ", when: "2026-12-05T15:00" }), null);
    assert.equal(normalizePayload({ kind: "video", url: "x" }), null);
    assert.equal(normalizePayload({ kind: "text", text: 5 }), null);
    assert.equal(normalizePayload(null), null);
    assert.equal(normalizePayload("offer"), null);
});

test("a received note is capped so a hostile sender can't flood the bubble", () => {
    const payload = normalizePayload({ kind: "offer", amount: 5, note: "n".repeat(5000) });
    assert.equal(payload.note.length, 200);
});

test("payloadText and cardFor describe each kind", () => {
    const offer = { kind: "offer", amount: 20, note: "cash" };
    assert.equal(payloadText(offer, "en-US"), "Offer: $20.00");
    assert.deepEqual(cardFor(offer, "en-US"), { kind: "offer", title: "Offer", main: "$20.00", detail: "", note: "cash" });

    const meetup = { kind: "meetup", place: "Library steps", when: "2026-12-05T15:00" };
    assert.match(payloadText(meetup, "en-US"), /^Meetup: Library steps, Sat, Dec 5/);
    assert.equal(cardFor(meetup, "en-US").main, "Library steps");
    assert.equal(cardFor({ kind: "text", text: "hi" }), null);
});
