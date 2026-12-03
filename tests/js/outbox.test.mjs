import test from "node:test";
import assert from "node:assert/strict";
import { Outbox, classifyError, sendError } from "../../wwwroot/js/chat/connection.js";

const hubError = message => new Error(`An unexpected error occurred invoking 'SendMessage' on the server. HubException: ${message}`);

function harness(send, { online = true } = {}) {
    const timers = [];
    harness.clock = 0;
    const changes = [];
    const box = new Outbox({
        send,
        isOnline: () => harness.online,
        onChange: item => changes.push(`${item.clientMessageId}:${item.status}`),
        setTimer: (fn, ms) => timers.push({ fn, ms }),
        now: () => harness.clock
    });
    harness.online = online;
    return { box, timers, changes };
}

test("classifyError: hub refusals, rate limits, crypto errors and dropped connections", () => {
    assert.deepEqual(classifyError(hubError("You can't message this person.")),
        { kind: "fatal", message: "You can't message this person." });
    assert.equal(classifyError(hubError("You're sending messages too quickly. Wait a moment.")).kind, "later");
    assert.equal(classifyError(new Error("Invocation canceled due to the underlying connection being closed.")).kind, "offline");
    assert.equal(classifyError(Object.assign(new Error("bad key"), { name: "CryptoError" })).kind, "fatal");
    assert.equal(classifyError(sendError("fatal", "nope")).kind, "fatal");
});

test("sends in order and reports each step", async () => {
    const sent = [];
    const { box, changes } = harness(async item => {
        sent.push(item.text);
        return { seq: sent.length, createdAt: "2026-12-02T10:00:00Z" };
    });
    box.add("c1", "one", "a");
    box.add("c1", "two", "b");
    await box.flush();
    assert.deepEqual(sent, ["one", "two"]);
    assert.equal(box.pendingFor("c1").length, 0);
    assert.deepEqual(changes, ["a:pending", "a:sending", "b:pending", "a:sent", "b:sending", "b:sent"]);
});

test("offline: nothing is sent until flushed while online, then the same id is used", async () => {
    const ids = [];
    const { box } = harness(async item => {
        ids.push(item.clientMessageId);
        return { seq: 1 };
    }, { online: false });
    box.add("c1", "hello", "id-1");
    await box.flush();
    assert.deepEqual(ids, []);
    assert.equal(box.pendingFor("c1")[0].status, "pending");

    harness.online = true;
    await box.flush();
    assert.deepEqual(ids, ["id-1"]);
});

test("a dropped connection keeps the message queued and stops so order is kept", async () => {
    const attempted = [];
    const { box } = harness(async item => {
        attempted.push(item.text);
        throw new Error("Invocation canceled due to the underlying connection being closed.");
    });
    box.add("c1", "one", "a");
    box.add("c1", "two", "b");
    await box.flush();
    assert.ok(!attempted.includes("two"), "the second message must not overtake the first");
    assert.deepEqual(box.pendingFor("c1").map(i => i.status), ["pending", "pending"]);
});

test("a refused message fails with the server's reason, can be retried or discarded", async () => {
    let refuse = true;
    const sent = [];
    const { box } = harness(async item => {
        if (refuse && item.text !== "next") throw hubError("Envelope is empty or too large.");
        sent.push(item.text);
        return { seq: 7 };
    });
    box.add("c1", "big", "a");
    box.add("c1", "next", "b");
    await box.flush();
    assert.deepEqual(sent, ["next"], "a refused message doesn't hold up the ones after it");
    const [failed] = box.pendingFor("c1");
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "Envelope is empty or too large.");

    refuse = false;
    box.retry("a");
    await box.flush();
    assert.equal(box.pendingFor("c1").length, 0);

    refuse = true;
    box.add("c1", "again", "c");
    await box.flush();
    box.discard("c");
    assert.equal(box.pendingFor("c1").length, 0);
});

test("rate limited: retried on a timer", async () => {
    let calls = 0;
    const { box, timers } = harness(async () => {
        calls++;
        if (calls === 1) throw hubError("You're sending messages too quickly. Wait a moment.");
        return { seq: 1 };
    });
    box.add("c1", "hi", "a");
    box.add("c1", "after", "b");
    await box.flush();
    await box.flush();
    assert.equal(calls, 1, "not retried before the delay, and nothing overtakes it");
    assert.equal(timers.length, 1);
    assert.equal(box.pendingFor("c1")[0].status, "pending");
    harness.clock = timers[0].ms;
    timers[0].fn();
    await box.flush();
    assert.equal(calls, 3);
    assert.equal(box.pendingFor("c1").length, 0);
});

test("the hub's echo can acknowledge a message before the invoke returns", async () => {
    let release;
    const { box, changes } = harness(() => new Promise(resolve => { release = resolve; }));
    box.add("c1", "hi", "a");
    await Promise.resolve();
    box.acknowledge("a", { seq: 3, createdAt: "x" });
    assert.equal(box.pendingFor("c1").length, 0);
    release({ seq: 3, createdAt: "x" });
    await box.flush();
    assert.equal(changes.filter(c => c === "a:sent").length, 1, "reported as sent exactly once");
});

test("pendingFor only returns that conversation", () => {
    const { box } = harness(async () => ({ seq: 1 }), { online: false });
    box.add("c1", "one", "a");
    box.add("c2", "two", "b");
    assert.deepEqual(box.pendingFor("c2").map(i => i.text), ["two"]);
});
