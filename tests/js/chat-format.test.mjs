import test from "node:test";
import assert from "node:assert/strict";
import {
    counterText, dayLabel, firstName, groupMessages, initials, matchesSearch,
    parseServerDate, previewText, quickReplies, relativeTime, shortName
} from "../../wwwroot/js/chat/format.js";

const at = (h, m = 0, day = 2) => new Date(2026, 11, day, h, m);

test("server dates without a zone are read as UTC", () => {
    assert.equal(parseServerDate("2026-12-02T10:00:00").toISOString(), "2026-12-02T10:00:00.000Z");
    assert.equal(parseServerDate("2026-12-02T10:00:00.1234567").getUTCHours(), 10);
    assert.equal(parseServerDate("2026-12-02T10:00:00Z").toISOString(), "2026-12-02T10:00:00.000Z");
    assert.equal(parseServerDate("2026-12-02T10:00:00+02:00").toISOString(), "2026-12-02T08:00:00.000Z");
    assert.ok(Number.isNaN(parseServerDate(null).getTime()));
});

test("names: initials, short names and first names", () => {
    assert.equal(initials("Sam Kim"), "SK");
    assert.equal(initials("priya"), "P");
    assert.equal(initials("  Ana  Maria  Lopez "), "AL");
    assert.equal(initials(""), "?");
    assert.equal(shortName("Sam Kim"), "Sam K.");
    assert.equal(shortName("Priya"), "Priya");
    assert.equal(shortName(null), "Student");
    assert.equal(firstName("Sam Kim"), "Sam");
    assert.equal(firstName(""), "the other student");
});

test("relative times for the conversation list", () => {
    const now = at(15, 0);
    assert.equal(relativeTime(at(14, 59, 2), now), "1m");
    assert.equal(relativeTime(new Date(now - 20 * 1000), now), "now");
    assert.equal(relativeTime(at(12, 0), now), "3h");
    assert.match(relativeTime(at(12, 0, 1), now, "en-US"), /^[A-Z][a-z]{2}$/); // yesterday -> weekday
    assert.match(relativeTime(at(12, 0, 1), new Date(2026, 11, 20), "en-US"), /^Dec 1$/);
});

test("day separators", () => {
    const now = at(15);
    assert.equal(dayLabel(at(9), now), "Today");
    assert.equal(dayLabel(at(23, 0, 1), now), "Yesterday");
    assert.match(dayLabel(new Date(2025, 0, 5), now, "en-US"), /2025/);
});

test("messages group by sender within five minutes and break across days", () => {
    const marks = groupMessages([
        { senderUid: "a", at: at(10, 0) },
        { senderUid: "a", at: at(10, 4) },
        { senderUid: "a", at: at(10, 20) },   // gap > 5 min
        { senderUid: "b", at: at(10, 21) },   // other sender
        { senderUid: "b", at: at(9, 0, 3) }   // next day
    ]);
    assert.deepEqual(marks.map(m => [m.groupStart, m.groupEnd, m.newDay]), [
        [true, false, true],
        [false, true, false],
        [true, true, false],
        [true, true, false],
        [true, true, true]
    ]);
    assert.deepEqual(groupMessages([]), []);
});

test("quick replies depend on the role", () => {
    assert.ok(quickReplies("Buyer").includes("Is this still available?"));
    assert.ok(quickReplies("Seller").some(text => /available/.test(text)));
    assert.notDeepEqual(quickReplies("Buyer"), quickReplies("Seller"));
});

test("character counter only appears near the limit", () => {
    assert.equal(counterText(10, 4000), null);
    assert.equal(counterText(3499, 4000), null);
    assert.deepEqual(counterText(3500, 4000, "en-US"), { text: "3,500 / 4,000", over: false });
    assert.equal(counterText(4001, 4000, "en-US").over, true);
});

test("previews and search", () => {
    const conversation = { name: "Sam Kim", bookTitle: "Calculus 8th", preview: { mine: true, text: "See you\n at  3" } };
    assert.equal(previewText(conversation), "You: See you at 3");
    assert.equal(previewText({ preview: null }), "No messages yet");
    assert.equal(previewText({ preview: { mine: false, text: "hi" } }), "hi");
    assert.ok(matchesSearch(conversation, "sam"));
    assert.ok(matchesSearch(conversation, "CALC"));
    assert.ok(matchesSearch(conversation, "you"));
    assert.ok(matchesSearch(conversation, ""));
    assert.ok(!matchesSearch(conversation, "physics"));
});

