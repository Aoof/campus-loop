// SignalR connection to /hubs/chat and the outbox that retries sends after reconnecting.
// The Outbox has no browser dependencies so it can be tested under `node --test`.

const RECONNECT_DELAYS = [0, 2000, 5000, 10000, 30000];
const RESTART_DELAY_MS = 15000;

/**
 * Sorts a failed send into what to do next.
 *   offline  the connection dropped: keep it queued and send when we're back
 *   later    the server asked us to slow down: retry on a timer
 *   fatal    the server refused it: show "Not sent" with the reason
 */
export function classifyError(error) {
    if (error && error.kind) return { kind: error.kind, message: error.message };
    const text = String((error && error.message) || error || "");
    const hub = text.indexOf("HubException:");
    if (hub >= 0) {
        const message = text.slice(hub + "HubException:".length).trim() || "The server refused this message.";
        return { kind: /too quickly/i.test(message) ? "later" : "fatal", message };
    }
    if (error && error.name === "CryptoError") return { kind: "fatal", message: text };
    return { kind: "offline", message: text };
}

export function sendError(kind, message) {
    const error = new Error(message);
    error.kind = kind;
    return error;
}

/**
 * Messages waiting to reach the server. Each keeps its clientMessageId across retries, and the
 * hub stores (sender, clientMessageId) once, so a retry after a lost acknowledgement can't duplicate.
 */
export class Outbox {
    /**
     * @param {object} options
     * @param {(item: object) => Promise<{seq: number, createdAt: string}>} options.send
     * @param {() => boolean} options.isOnline
     * @param {(item: object) => void} [options.onChange]   called after every status change
     * @param {number} [options.retryDelayMs]
     * @param {(fn: Function, ms: number) => any} [options.setTimer]
     * @param {() => number} [options.now]
     */
    constructor(options) {
        this.send = options.send;
        this.isOnline = options.isOnline;
        this.onChange = options.onChange || (() => { });
        this.retryDelayMs = options.retryDelayMs ?? 3000;
        this.setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
        this.now = options.now || (() => Date.now());
        this.items = new Map();
        this.flushing = null;
        this.again = false;
        this.timer = null;
    }

    // `payload` is set for offers and meetups; `text` is then their plain-text form.
    add(conversationId, text, clientMessageId, payload = null) {
        const item = {
            clientMessageId,
            conversationId,
            text,
            payload,
            status: "pending",
            error: null,
            queuedAt: new Date()
        };
        this.items.set(clientMessageId, item);
        this.onChange(item);
        this.flush();
        return item;
    }

    pendingFor(conversationId) {
        return [...this.items.values()].filter(item => item.conversationId === conversationId);
    }

    retry(clientMessageId) {
        const item = this.items.get(clientMessageId);
        if (!item || item.status !== "failed") return;
        item.status = "pending";
        item.error = null;
        item.notBefore = 0;
        this.onChange(item);
        this.flush();
    }

    discard(clientMessageId) {
        const item = this.items.get(clientMessageId);
        if (!item || item.status === "sending") return;
        this.items.delete(clientMessageId);
        item.status = "discarded";
        this.onChange(item);
    }

    // The hub's MessageReceived echo can arrive before the invoke result.
    acknowledge(clientMessageId, result) {
        const item = this.items.get(clientMessageId);
        if (!item) return;
        this.complete(item, result);
    }

    complete(item, result) {
        if (!this.items.has(item.clientMessageId)) return;
        this.items.delete(item.clientMessageId);
        item.status = "sent";
        item.seq = result && result.seq;
        item.createdAt = result && result.createdAt;
        this.onChange(item);
    }

    // Sends queued items one at a time, oldest first, so they arrive in order.
    flush() {
        if (this.flushing) {
            this.again = true;
            return this.flushing;
        }
        this.flushing = (async () => {
            try {
                do {
                    this.again = false;
                    await this.drain();
                } while (this.again);
            } finally {
                this.flushing = null;
            }
        })();
        return this.flushing;
    }

    async drain() {
        for (const item of [...this.items.values()]) {
            if (item.status !== "pending" || !this.items.has(item.clientMessageId)) continue;
            if (!this.isOnline()) return;
            if (item.notBefore && this.now() < item.notBefore) return; // rate limited: wait, and keep order

            item.status = "sending";
            this.onChange(item);
            try {
                const result = await this.send(item);
                this.complete(item, result);
            } catch (error) {
                if (!this.items.has(item.clientMessageId)) continue; // acknowledged meanwhile
                const { kind, message } = classifyError(error);
                if (kind === "fatal") {
                    item.status = "failed";
                    item.error = message;
                    this.onChange(item);
                    continue;
                }
                item.status = "pending";
                if (kind === "later") item.notBefore = this.now() + this.retryDelayMs;
                this.onChange(item);
                if (kind === "later" && !this.timer) {
                    this.timer = this.setTimer(() => {
                        this.timer = null;
                        this.flush();
                    }, this.retryDelayMs);
                }
                return; // keep order: nothing after it goes first
            }
        }
    }
}

/**
 * @param {object} options
 * @param {() => Promise<string>} options.accessTokenFactory   called on every (re)connect, so tokens stay fresh
 * @param {{[event: string]: Function}} options.handlers       server events (MessageReceived, Typing, ReadUpTo)
 * @param {(state: "connecting"|"connected"|"reconnecting"|"offline", previous: string) => void} options.onStateChange
 */
export function createConnection(options) {
    const signalR = globalThis.signalR;
    if (!signalR) throw new Error("The SignalR client did not load.");

    const connection = new signalR.HubConnectionBuilder()
        .withUrl("/hubs/chat", { accessTokenFactory: options.accessTokenFactory })
        .withAutomaticReconnect(RECONNECT_DELAYS)
        .configureLogging(signalR.LogLevel.None) // URLs carry the access token; keep them out of the console
        .build();

    for (const [event, handler] of Object.entries(options.handlers || {})) {
        connection.on(event, handler);
    }

    let state = "connecting";
    let restartTimer = null;
    let stopped = false;

    function setState(next) {
        if (next === state) return;
        const previous = state;
        state = next;
        if (options.onStateChange) options.onStateChange(next, previous);
    }

    function lostState() {
        return navigator.onLine === false ? "offline" : "reconnecting";
    }

    function scheduleRestart(delay) {
        if (stopped || restartTimer) return;
        restartTimer = setTimeout(function () {
            restartTimer = null;
            start();
        }, delay);
    }

    async function start() {
        if (stopped || connection.state !== signalR.HubConnectionState.Disconnected) return;
        try {
            await connection.start();
            setState("connected");
        } catch (error) {
            setState(lostState());
            scheduleRestart(RESTART_DELAY_MS);
        }
    }

    connection.onreconnecting(function () { setState(lostState()); });
    connection.onreconnected(function () { setState("connected"); });
    // Automatic reconnect gave up, or the server closed the socket (e.g. the ID token expired).
    connection.onclose(function () {
        if (stopped) return;
        setState(lostState());
        scheduleRestart(navigator.onLine === false ? RESTART_DELAY_MS : 1000);
    });

    window.addEventListener("online", function () {
        if (restartTimer) {
            clearTimeout(restartTimer);
            restartTimer = null;
        }
        if (state !== "connected") setState("reconnecting");
        start();
    });
    window.addEventListener("offline", function () { setState("offline"); });

    return {
        start,
        get state() { return state; },
        get connected() { return connection.state === signalR.HubConnectionState.Connected; },
        invoke(method, ...args) { return connection.invoke(method, ...args); },
        async stop() {
            stopped = true;
            await connection.stop();
        }
    };
}
