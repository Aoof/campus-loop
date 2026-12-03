// The Messages page (/Messages) for buyers and sellers.
// Flow: sign in -> verified email -> this browser's keys registered -> conversation list + live socket.
// Plain text only ever exists in this page's memory; the server sees ciphertext envelopes.
import { auth, db, get, onValue, ref, sendEmailVerification } from "../firebase.js";
import { formatPrice, friendlyError, idToken, requireUser } from "../session.js";
import {
    blockUser, ensureRegisteredDevice, getMessages, listConversations, openConversation, reportConversation
} from "./api.js";
import { ChatClient } from "./client.js";
import { Outbox, createConnection, sendError } from "./connection.js";
import { MAX_PLAINTEXT_CHARS } from "./crypto.js";
import * as fmt from "./format.js";
import { buildMeetup, buildOffer, cardFor, payloadText } from "./payload.js";

const PAGE_SIZE = 50;
const NEAR_BOTTOM_PX = 120;
const LOAD_OLDER_PX = 80;
const TYPING_SEND_MS = 2500;
const TYPING_SHOW_MS = 4000;
const QUICK_REPLY_UNTIL = 4;
const REPORT_MESSAGES = 20;
const REPORT_MAX_CHARS = 250 * 1024;

const $ = id => document.getElementById(id);
const el = {
    gate: $("chat-gate"), gateTitle: $("chat-gate-title"), gateText: $("chat-gate-text"), gateActions: $("chat-gate-actions"),
    shell: $("chat-shell"), alert: $("chat-alert"), search: $("chat-search"),
    filter: $("chat-filter"), filterTitle: $("chat-filter-title"), filterClear: $("chat-filter-clear"),
    list: $("chat-conversations"), listEmpty: $("chat-list-empty"), listEmptyText: $("chat-list-empty-text"),
    listEmptyAction: $("chat-list-empty-action"), itemTemplate: $("chat-conversation-template"),
    placeholder: $("chat-placeholder"), thread: $("chat-thread"), back: $("chat-back"),
    avatar: $("chat-thread-avatar"), name: $("chat-thread-name"), role: $("chat-thread-role"),
    lock: $("chat-lock"), lockText: $("chat-lock-text"),
    menuSafety: $("chat-menu-safety"), menuReport: $("chat-menu-report"), menuBlock: $("chat-menu-block"),
    listingImage: $("chat-listing-image"), listingPlaceholder: $("chat-listing-placeholder"),
    listingTitle: $("chat-listing-title"), listingPrice: $("chat-listing-price"), listingStatus: $("chat-listing-status"),
    listingLink: $("chat-listing-link"), listingBanner: $("chat-listing-banner"), connection: $("chat-connection"),
    scroll: $("chat-scroll"), intro: $("chat-intro"), introClose: $("chat-intro-close"),
    older: $("chat-older"), log: $("chat-log"), newPill: $("chat-new-pill"),
    typing: $("chat-typing"), trust: $("chat-trust"), trustText: $("chat-trust-text"), trustReview: $("chat-trust-review"),
    quick: $("chat-quick"), form: $("chat-form"), input: $("chat-input"), send: $("chat-send"),
    note: $("chat-composer-note"), counter: $("chat-counter"),
    safetyModal: $("chat-safety-modal"), safetyChanged: $("chat-safety-changed"), safetyIntro: $("chat-safety-intro"),
    safetyNumber: $("chat-safety-number"), safetyState: $("chat-safety-state"),
    safetyAccept: $("chat-safety-accept"), safetyVerify: $("chat-safety-verify"),
    reportModal: $("chat-report-modal"), reportForm: $("chat-report-form"), reportError: $("chat-report-error"),
    reportReason: $("chat-report-reason"), reportDetails: $("chat-report-details"), reportAttach: $("chat-report-attach"),
    reportSubmit: $("chat-report-submit"),
    offerButton: $("chat-offer"), meetupButton: $("chat-meetup"),
    cardModal: $("chat-card-modal"), cardForm: $("chat-card-form"), cardTitle: $("chat-card-title"),
    cardOffer: $("chat-card-offer"), cardMeetup: $("chat-card-meetup"), cardAmount: $("chat-card-amount"),
    cardPlace: $("chat-card-place"), cardWhen: $("chat-card-when"), cardNote: $("chat-card-note"),
    cardError: $("chat-card-error"),
    blockModal: $("chat-block-modal"), blockText: $("chat-block-text"), blockError: $("chat-block-error"),
    blockConfirm: $("chat-block-confirm")
};

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const wide = window.matchMedia("(min-width: 768px)");

const state = {
    me: null,
    myRole: null,
    client: null,
    connection: null,
    outbox: null,
    conversations: new Map(),
    names: new Map(),
    drafts: new Map(),
    activeId: null,
    thread: null,        // { id, messages: Map<seq, message>, hasMore, loaded, loadingOlder, notices, error, keysError }
    openToken: 0,
    search: "",
    listingFilter: null,
    unsubscribeBook: null,
    typingTimer: null,
    lastTypingSent: 0,
    connectedOnce: false,
    listRefreshTimer: null,
    safetyNumber: null
};

// ---- gate (states before the chat itself can show) ---------------------------------------

function showGate(title, text, actions) {
    el.shell.classList.add("d-none");
    el.gate.classList.remove("d-none");
    el.gateTitle.textContent = title;
    el.gateText.textContent = text;
    const buttons = (actions || []).map(function (action) {
        const node = document.createElement(action.href ? "a" : "button");
        node.className = `btn ${action.primary ? "btn-primary" : "btn-outline-secondary"}`;
        node.textContent = action.label;
        if (action.href) {
            node.href = action.href;
        } else {
            node.type = "button";
            node.addEventListener("click", () => action.onClick(node));
        }
        return node;
    });
    el.gateActions.replaceChildren(...buttons);
    el.gateActions.classList.toggle("d-none", buttons.length === 0);
}

function showShell() {
    el.gate.classList.add("d-none");
    el.shell.classList.remove("d-none");
}

async function emailIsVerified(user) {
    if (!user.emailVerified) {
        try { await user.reload(); } catch (error) { /* offline: use what we have */ }
    }
    const current = auth.currentUser || user;
    if (!current.emailVerified) return false;
    // The server reads email_verified from the token, which can be older than the account.
    const token = await current.getIdTokenResult();
    if (token.claims.email_verified !== true) await current.getIdToken(true);
    return true;
}

function showVerifyGate(user) {
    showGate(
        "Verify your email to use Messages",
        `Messages are only open to verified students. Open the link we sent to ${user.email}, then come back here.`,
        [
            {
                label: "I've verified it",
                primary: true,
                onClick: async function (button) {
                    button.disabled = true;
                    try {
                        await user.reload();
                        if ((auth.currentUser || user).emailVerified) {
                            await (auth.currentUser || user).getIdToken(true);
                            window.location.reload();
                            return;
                        }
                        el.gateText.textContent = "Your email isn't verified yet. Open the link in the email, then try again.";
                    } catch (error) {
                        el.gateText.textContent = friendlyError(error);
                    }
                    button.disabled = false;
                }
            },
            {
                label: "Resend email",
                onClick: async function (button) {
                    button.disabled = true;
                    try {
                        await sendEmailVerification(auth.currentUser || user);
                        el.gateText.textContent = `Sent. Check ${user.email} (and your spam folder).`;
                    } catch (error) {
                        el.gateText.textContent = friendlyError(error);
                        button.disabled = false;
                    }
                }
            }
        ]
    );
}

// ---- helpers ------------------------------------------------------------------------------

function active() {
    return state.activeId ? state.conversations.get(state.activeId) || null : null;
}

function firstNameOf(conversation) {
    return fmt.firstName(conversation && conversation.name);
}

function setAvatar(node, conversation) {
    node.textContent = fmt.initials(conversation.name);
}

function isSafeImage(url) {
    return typeof url === "string" && url.startsWith("https://");
}

function showAlert(message) {
    el.alert.textContent = message;
    el.alert.classList.toggle("d-none", !message);
}

function currentUrl() {
    const params = new URLSearchParams();
    if (state.activeId) params.set("c", state.activeId);
    if (state.listingFilter) params.set("listing", state.listingFilter);
    const query = params.toString();
    return `/Messages${query ? `?${query}` : ""}`;
}

function nearBottom() {
    const s = el.scroll;
    return s.scrollHeight - s.scrollTop - s.clientHeight < NEAR_BOTTOM_PX;
}

function scrollToBottom(smooth) {
    el.scroll.scrollTo({ top: el.scroll.scrollHeight, behavior: smooth && !reducedMotion.matches ? "smooth" : "auto" });
    el.newPill.classList.add("d-none");
}

function threadVisible() {
    return Boolean(state.thread) && document.visibilityState === "visible"
        && (wide.matches || el.shell.dataset.view === "thread");
}

// ---- conversation list --------------------------------------------------------------------

async function loadNames(uids) {
    await Promise.all(uids.filter(uid => !state.names.has(uid)).map(async function (uid) {
        let name = null;
        try {
            const snapshot = await get(ref(db, `publicProfiles/${uid}`));
            name = snapshot.exists() ? snapshot.val().fullName : null;
        } catch (error) { /* fall back below */ }
        state.names.set(uid, name || "Student");
    }));
    for (const conversation of state.conversations.values()) {
        conversation.name = state.names.get(conversation.otherUid) || conversation.name;
    }
}

async function updatePreview(conversation) {
    const last = conversation.lastMessage;
    if (!last) {
        conversation.preview = null;
        return;
    }
    const result = await state.client.decrypt(conversation, last);
    conversation.preview = {
        mine: last.senderUid === state.me,
        text: result.ok ? result.text
            : result.status === "missing" ? "Encrypted message" : "Message couldn't be verified"
    };
}

async function loadConversations() {
    const list = await listConversations();
    const seen = new Set();
    for (const raw of list) {
        seen.add(raw.id);
        const existing = state.conversations.get(raw.id);
        const conversation = Object.assign(existing || { preview: null, name: null }, raw);
        conversation.lastAt = fmt.parseServerDate(raw.lastMessageAt);
        // Reads we already sent may not have reached the server yet.
        if (existing && existing.lastReadSeq > raw.lastReadSeq) conversation.lastReadSeq = existing.lastReadSeq;
        if (raw.id === state.activeId && threadVisible() && nearBottom()) conversation.unread = 0;
        state.conversations.set(raw.id, conversation);
    }
    for (const id of [...state.conversations.keys()]) {
        if (!seen.has(id)) state.conversations.delete(id);
    }
    await loadNames([...new Set(list.map(c => c.otherUid))]);
    renderList();
    updateUnread();
    await Promise.all([...state.conversations.values()].map(updatePreview));
    renderList();
}

function scheduleListRefresh() {
    clearTimeout(state.listRefreshTimer);
    state.listRefreshTimer = setTimeout(function () {
        loadConversations().catch(() => { });
    }, 400);
}

function renderConversationItem(conversation, now) {
    const node = el.itemTemplate.content.firstElementChild.cloneNode(true);
    const field = name => node.querySelector(`[data-field="${name}"]`);
    const link = node.querySelector("a");
    const unread = conversation.unread > 0;

    link.href = `/Messages?c=${encodeURIComponent(conversation.id)}`;
    link.dataset.id = conversation.id;
    link.classList.toggle("is-unread", unread);
    if (conversation.id === state.activeId) link.setAttribute("aria-current", "true");

    setAvatar(field("avatar"), conversation);
    field("name").textContent = conversation.name ? fmt.shortName(conversation.name) : "…";
    field("time").textContent = fmt.relativeTime(conversation.lastAt, now);
    field("time").dateTime = conversation.lastAt.toISOString();
    field("book").textContent = conversation.bookTitle;
    field("bookPrice").textContent = formatPrice(conversation.bookPrice);
    if (isSafeImage(conversation.bookImageUrl)) {
        field("thumb").src = conversation.bookImageUrl;
        field("thumb").classList.remove("d-none");
    }
    field("preview").textContent = conversation.blocked ? "Blocked" : fmt.previewText(conversation);
    field("unread").textContent = unread ? `, ${conversation.unread} unread` : "";
    field("dot").classList.toggle("d-none", !unread);

    link.addEventListener("click", function (event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        openThread(conversation.id, { focus: true });
    });
    return node;
}

function renderList() {
    const focusedId = document.activeElement && document.activeElement.closest
        && el.list.contains(document.activeElement) ? document.activeElement.dataset.id : null;

    const all = [...state.conversations.values()];
    const now = new Date();
    const visible = all
        .filter(c => !state.listingFilter || c.bookId === state.listingFilter)
        .filter(c => fmt.matchesSearch(c, state.search))
        .sort((a, b) => b.lastAt - a.lastAt);

    el.list.replaceChildren(...visible.map(c => renderConversationItem(c, now)));
    if (focusedId) {
        const again = el.list.querySelector(`[data-id="${CSS.escape(focusedId)}"]`);
        if (again) again.focus();
    }

    const filtered = state.listingFilter ? all.filter(c => c.bookId === state.listingFilter) : all;
    el.listEmpty.classList.toggle("d-none", visible.length > 0);
    el.listEmptyAction.classList.add("d-none");
    if (!visible.length) {
        if (filtered.length) {
            el.listEmptyText.textContent = "No conversations match your search.";
        } else if (state.listingFilter) {
            el.listEmptyText.textContent = "Nobody has messaged you about this listing yet.";
        } else if (state.myRole === "Seller") {
            el.listEmptyText.textContent = "When a buyer messages you about a listing, it shows up here.";
        } else {
            el.listEmptyText.textContent = "No conversations yet. Find a book and tap Message seller.";
            el.listEmptyAction.classList.remove("d-none");
        }
    }

    el.filter.classList.toggle("d-none", !state.listingFilter);
    if (state.listingFilter) {
        const match = filtered[0];
        el.filterTitle.textContent = match ? match.bookTitle : "this listing";
    }
}

function updateUnread() {
    const count = [...state.conversations.values()].filter(c => c.unread > 0).length;
    document.title = `${count ? `(${count}) ` : ""}Messages - CampusLoop`;
    window.dispatchEvent(new CustomEvent("campusloop:unread", { detail: { count } }));
}

// ---- thread -------------------------------------------------------------------------------

function addMessages(messages) {
    for (const message of messages) {
        if (!state.thread.messages.has(message.seq)) {
            state.thread.messages.set(message.seq, { ...message, at: fmt.parseServerDate(message.createdAt), result: null });
        }
    }
}

async function decryptThread(conversation) {
    const thread = state.thread;
    await Promise.all([...thread.messages.values()].map(async function (message) {
        if (!message.result || message.result.code === "unknown-sender") {
            message.result = await state.client.decrypt(conversation, message);
        }
    }));
}

function noticeText(notice, conversation) {
    const first = firstNameOf(conversation);
    switch (notice) {
        case "contact-device": return `${first} signed in on a new device.`;
        case "own-device": return "You signed in on another browser. It can read new messages too.";
        case "contact-changed": return `${first}'s security keys changed. Check the safety number before you send anything.`;
        default: return notice;
    }
}

async function refreshTrust(conversation) {
    const thread = state.thread;
    try {
        const info = await state.client.refreshDevices(conversation);
        if (state.thread !== thread) return;
        thread.keysError = null;
        for (const notice of info.notices) {
            const text = noticeText(notice, conversation);
            if (!thread.notices.includes(text)) thread.notices.push(text);
        }
    } catch (error) {
        if (state.thread === thread) thread.keysError = "Couldn't load encryption keys. Check your connection.";
    }
    if (state.thread === thread) {
        updateComposer();
        renderLock();
    }
}

async function openThread(id, options) {
    const conversation = state.conversations.get(id);
    if (!conversation) return;
    const token = ++state.openToken;

    if (state.thread) state.drafts.set(state.thread.id, el.input.value);
    state.activeId = id;
    state.thread = {
        id, messages: new Map(), hasMore: true, loaded: false, loadingOlder: false,
        notices: [], error: null, keysError: null
    };
    history.replaceState(null, "", currentUrl());

    el.shell.dataset.view = "thread";
    el.placeholder.classList.add("d-none");
    el.thread.classList.remove("d-none");
    el.typing.textContent = "";
    el.newPill.classList.add("d-none");
    el.input.value = state.drafts.get(id) || "";
    autosize();
    updateCounter();

    renderHeader(conversation);
    watchListing(conversation);
    renderList();
    el.log.replaceChildren();
    el.older.replaceChildren(skeleton());
    el.intro.classList.toggle("d-none", localStorage.getItem(`campusloop.chat.intro.${state.me}`) === "1");
    updateComposer();
    renderQuick();

    try {
        const [page] = await Promise.all([getMessages(id, null, PAGE_SIZE), refreshTrust(conversation)]);
        if (token !== state.openToken) return;
        addMessages(page);
        state.thread.hasMore = page.length === PAGE_SIZE;
        await decryptThread(conversation);
    } catch (error) {
        if (token !== state.openToken) return;
        state.thread.error = error.message || "Couldn't load messages.";
    }
    if (token !== state.openToken) return;

    state.thread.loaded = true;
    renderThread();
    scrollToBottom(false);
    updateComposer();
    renderQuick();
    markReadIfVisible();
    if (options && options.focus && !el.input.disabled) el.input.focus();
}

function closeThread() {
    if (state.thread) state.drafts.set(state.thread.id, el.input.value);
    const previous = state.activeId;
    state.activeId = null;
    state.thread = null;
    state.openToken++;
    if (state.unsubscribeBook) {
        state.unsubscribeBook();
        state.unsubscribeBook = null;
    }
    el.shell.dataset.view = "list";
    el.thread.classList.add("d-none");
    el.placeholder.classList.remove("d-none");
    history.replaceState(null, "", currentUrl());
    renderList();
    const item = previous && el.list.querySelector(`[data-id="${CSS.escape(previous)}"]`);
    if (item) item.focus();
}

function renderHeader(conversation) {
    setAvatar(el.avatar, conversation);
    el.name.textContent = conversation.name || "Student";
    el.role.textContent = conversation.myRole === "Seller" ? "Buyer" : "Seller";
    el.menuBlock.textContent = conversation.blockedByMe ? "Blocked" : `Block ${firstNameOf(conversation)}…`;
    el.menuBlock.disabled = Boolean(conversation.blockedByMe);
    renderLock();
}

async function renderLock() {
    const conversation = active();
    if (!conversation) return;
    const blocker = state.client.sendBlocker(conversation.id);
    el.lock.classList.toggle("is-warning", blocker === "changed");
    el.lock.classList.remove("is-verified");
    if (blocker === "changed") {
        el.lockText.textContent = "Keys changed";
        return;
    }
    el.lockText.textContent = "End-to-end encrypted";
    if (blocker === "loading") return;
    try {
        const { verified } = await state.client.safety(conversation);
        if (active() !== conversation) return;
        el.lock.classList.toggle("is-verified", verified);
        el.lockText.textContent = verified ? "Encrypted, verified" : "End-to-end encrypted";
    } catch (error) { /* keep the plain label */ }
}

function watchListing(conversation) {
    if (state.unsubscribeBook) state.unsubscribeBook();
    renderListing(conversation, undefined);
    state.unsubscribeBook = onValue(ref(db, `books/${conversation.bookId}`), function (snapshot) {
        if (state.activeId === conversation.id) renderListing(conversation, snapshot.exists() ? snapshot.val() : null);
    }, function () {
        if (state.activeId === conversation.id) renderListing(conversation, undefined);
    });
}

// live: undefined = unknown, null = deleted, object = current listing
function renderListing(conversation, live) {
    const title = (live && live.title) || conversation.bookTitle;
    const price = live && live.price !== undefined ? live.price : conversation.bookPrice;
    const image = (live && live.imageUrl) || conversation.bookImageUrl;
    const status = live === undefined ? "" : live === null ? "Removed" : live.status;

    el.listingTitle.textContent = title;
    el.listingPrice.textContent = formatPrice(price);
    el.listingStatus.textContent = status;
    el.listingStatus.dataset.status = status;

    const showImage = isSafeImage(image);
    el.listingImage.classList.toggle("d-none", !showImage);
    el.listingPlaceholder.classList.toggle("d-none", showImage);
    if (showImage && el.listingImage.getAttribute("src") !== image) {
        el.listingImage.src = image;
        el.listingImage.alt = title;
    }

    const banners = {
        Sold: "This listing is marked sold. You can keep chatting.",
        Unavailable: "This listing is currently unavailable.",
        Removed: "This listing was removed. The conversation stays here."
    };
    el.listingBanner.textContent = banners[status] || "";
    el.listingBanner.classList.toggle("d-none", !banners[status]);

    const canEdit = conversation.myRole === "Seller" && live;
    el.listingLink.classList.toggle("d-none", !canEdit);
    if (canEdit) el.listingLink.href = `/Book/Edit/${encodeURIComponent(conversation.bookId)}`;
}

function skeleton() {
    const wrapper = document.createElement("div");
    wrapper.className = "chat-skeleton";
    for (const side of ["theirs", "mine", "theirs"]) {
        const line = document.createElement("span");
        line.className = `chat-skeleton-line ${side}`;
        wrapper.appendChild(line);
    }
    return wrapper;
}

// Builds what the thread should show. Each row has a stable key; the reconciler below only
// adds or replaces rows whose content changed, so the role="log" region announces just new ones.
function buildRows(conversation) {
    const now = new Date();
    const thread = state.thread;
    const sent = [...thread.messages.values()].sort((a, b) => a.seq - b.seq).map(m => ({
        key: `${m.senderUid}:${m.clientMessageId}`,
        senderUid: m.senderUid,
        mine: m.senderUid === state.me,
        at: m.at,
        seq: m.seq,
        status: m.result ? m.result.status : "loading",
        text: m.result ? m.result.text : null,
        payload: m.result ? m.result.payload : null
    }));
    const sentKeys = new Set(sent.map(m => m.key));
    const pending = state.outbox.pendingFor(conversation.id)
        .map(item => ({
            key: `${state.me}:${item.clientMessageId}`,
            senderUid: state.me,
            mine: true,
            at: item.queuedAt,
            seq: null,
            status: "ok",
            text: item.text,
            payload: item.payload,
            outbox: item
        }))
        .filter(m => !sentKeys.has(m.key));
    const all = [...sent, ...pending];

    const marks = fmt.groupMessages(all.map(m => ({ senderUid: m.status === "missing" ? "\u0000" : m.senderUid, at: m.at })));
    let lastOwnSent = -1;
    all.forEach((m, i) => { if (m.mine && m.seq) lastOwnSent = i; });

    const rows = [];
    const other = firstNameOf(conversation);
    let missingRow = null;

    all.forEach(function (m, i) {
        const mark = marks[i];
        if (mark.newDay) {
            rows.push({ key: `day:${fmt.dayKey(m.at)}`, type: "day", text: fmt.dayLabel(m.at, now) });
            missingRow = null;
        }
        if (m.status === "missing") {
            if (missingRow) {
                missingRow.count++;
            } else {
                missingRow = { key: `missing:${m.key}`, type: "system", count: 1 };
                rows.push(missingRow);
            }
            return;
        }
        missingRow = null;

        const time = fmt.timeLabel(m.at);
        rows.push({
            key: `m:${m.key}`,
            type: "message",
            mine: m.mine,
            status: m.status,
            text: m.status === "ok" ? m.text : m.status === "loading" ? "…" : "This message couldn't be verified.",
            card: m.status === "ok" && m.payload ? cardFor(m.payload) : null,
            label: `${m.mine ? "You" : other}, ${time}: `,
            className: [mark.groupStart ? "is-first" : "", mark.groupEnd ? "is-last" : ""].join(" ")
        });

        if (m.outbox) {
            const failed = m.outbox.status === "failed";
            rows.push({
                key: `meta:${m.key}`,
                type: "meta",
                mine: true,
                failed,
                id: m.outbox.clientMessageId,
                text: failed ? `Not sent: ${m.outbox.error || "Something went wrong."}` : "Sending…"
            });
        } else if (mark.groupEnd || i === lastOwnSent) {
            let text = time;
            if (i === lastOwnSent) text += Number(conversation.otherReadSeq) >= m.seq ? ", read" : ", sent";
            rows.push({ key: `meta:${m.key}`, type: "meta", mine: m.mine, text });
        }
    });

    for (const row of rows) {
        if (row.type === "system" && row.count) {
            row.text = row.count === 1
                ? "1 message was sent before this browser was set up. Read it on your other device."
                : `${row.count} messages were sent before this browser was set up. Read them on your other device.`;
            delete row.count;
        }
    }
    if (thread.loaded && all.length === 0 && !thread.error) {
        rows.push({
            key: "empty",
            type: "system",
            text: conversation.myRole === "Buyer"
                ? `Say hi to ${other} and ask about the book.`
                : `${other} is interested in this listing. Say hi!`
        });
    }
    thread.notices.forEach((text, i) => rows.push({ key: `notice:${i}:${text}`, type: "system", text }));
    if (thread.error) rows.push({ key: "error", type: "system", text: thread.error, error: true });
    return rows;
}

function createRow(row) {
    const node = document.createElement("div");
    if (row.type === "day") {
        node.className = "chat-day";
        const label = document.createElement("span");
        label.textContent = row.text;
        node.appendChild(label);
    } else if (row.type === "system") {
        node.className = `chat-system${row.error ? " is-error" : ""}`;
        node.textContent = row.text;
    } else if (row.type === "message") {
        const bubble = document.createElement("div");
        bubble.className = `chat-bubble${row.status === "invalid" ? " is-invalid" : ""}`;
        const label = document.createElement("span");
        label.className = "visually-hidden";
        label.textContent = row.label;
        bubble.append(label);
        if (row.card) {
            bubble.classList.add("is-card", `is-${row.card.kind}`);
            bubble.append(buildCard(row.card));
        } else {
            bubble.append(document.createTextNode(row.text));
        }
        node.appendChild(bubble);
    } else if (row.type === "meta") {
        const text = document.createElement("span");
        text.textContent = row.text;
        node.appendChild(text);
        if (row.failed) {
            for (const [action, label] of [["retry", "Retry"], ["discard", "Delete"]]) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "btn btn-link btn-sm p-0 ms-2";
                button.dataset.action = action;
                button.dataset.id = row.id;
                button.textContent = label;
                node.appendChild(button);
            }
        }
    }
    return node;
}

function buildCard(card) {
    const wrap = document.createElement("div");
    wrap.className = "chat-card";
    const parts = [["chat-card-title", card.title], ["chat-card-main", card.main], ["chat-card-detail", card.detail], ["chat-card-note", card.note]];
    for (const [className, text] of parts) {
        if (!text) continue;
        const line = document.createElement("div");
        line.className = className;
        line.textContent = text;
        wrap.appendChild(line);
    }
    return wrap;
}

function baseClass(row) {
    if (row.type === "message") return `chat-row ${row.mine ? "is-mine" : "is-theirs"}`;
    if (row.type === "meta") return `chat-meta ${row.mine ? "is-mine" : "is-theirs"}${row.failed ? " is-failed" : ""}`;
    return null;
}

function reconcile(container, rows) {
    const existing = new Map();
    for (const child of container.children) existing.set(child.dataset.key, child);

    let cursor = container.firstElementChild;
    for (const row of rows) {
        const { className, ...content } = row;
        const signature = JSON.stringify(content);
        let node = existing.get(row.key);
        if (node && node.dataset.sig === signature) {
            existing.delete(row.key);
        } else {
            node = createRow(row);
            node.dataset.key = row.key;
            node.dataset.sig = signature;
        }
        const base = baseClass(row);
        if (base) node.className = `${base} ${className || ""}`.trim();

        if (node === cursor) cursor = cursor.nextElementSibling;
        else container.insertBefore(node, cursor);
    }
    for (const node of existing.values()) {
        if (node.parentNode === container) node.remove();
    }
}

function renderThread() {
    const conversation = active();
    if (!conversation || !state.thread) return;
    reconcile(el.log, buildRows(conversation));

    const thread = state.thread;
    if (thread.loadingOlder || !thread.loaded) {
        if (!el.older.firstChild) el.older.replaceChildren(skeleton());
    } else if (!thread.hasMore && thread.messages.size > 0) {
        el.older.textContent = `This is the start of your conversation about “${conversation.bookTitle}”`;
    } else {
        el.older.replaceChildren();
    }
}

async function loadOlder() {
    const thread = state.thread;
    const conversation = active();
    if (!thread || !conversation || !thread.loaded || !thread.hasMore || thread.loadingOlder) return;
    if (thread.messages.size === 0) {
        thread.hasMore = false;
        return;
    }
    const oldest = Math.min(...thread.messages.keys());
    thread.loadingOlder = true;
    el.log.setAttribute("aria-busy", "true");
    renderThread();
    try {
        const page = await getMessages(thread.id, oldest, PAGE_SIZE);
        if (state.thread !== thread) return;
        addMessages(page);
        thread.hasMore = page.length === PAGE_SIZE;
        await decryptThread(conversation);
    } catch (error) {
        // Leave hasMore as it was; scrolling up again retries.
    }
    if (state.thread !== thread) return;
    thread.loadingOlder = false;
    const fromBottom = el.scroll.scrollHeight - el.scroll.scrollTop;
    renderThread();
    el.scroll.scrollTop = el.scroll.scrollHeight - fromBottom;
    el.log.removeAttribute("aria-busy");
}

function markReadIfVisible() {
    const conversation = active();
    const thread = state.thread;
    if (!conversation || !thread || !thread.loaded || !threadVisible() || !nearBottom()) return;

    const latest = thread.messages.size ? Math.max(...thread.messages.keys()) : 0;
    if (conversation.unread) {
        conversation.unread = 0;
        renderList();
        updateUnread();
    }
    if (latest <= (conversation.lastReadSeq || 0)) return;
    conversation.lastReadSeq = latest;
    sendRead(conversation);
}

function sendRead(conversation) {
    if (!state.connection.connected) {
        conversation.readPending = true;
        return;
    }
    conversation.readPending = false;
    state.connection.invoke("MarkRead", conversation.id, conversation.lastReadSeq).catch(function () {
        conversation.readPending = true;
    });
}

// ---- composer -----------------------------------------------------------------------------

function updateComposer() {
    const conversation = active();
    const thread = state.thread;
    if (!conversation || !thread) return;
    const first = firstNameOf(conversation);
    const blocker = state.client.sendBlocker(conversation.id);

    let note = "";
    let disabled = false;
    if (conversation.blocked) {
        disabled = true;
        note = conversation.blockedByMe
            ? `You blocked ${first}. Neither of you can send messages here.`
            : "You can't reply to this conversation.";
    } else if (thread.keysError) {
        disabled = true;
        note = thread.keysError;
    } else if (blocker === "loading") {
        disabled = true;
        note = "Setting up encryption…";
    } else if (blocker === "changed") {
        disabled = true;
    } else if (blocker === "no-devices") {
        disabled = true;
        note = `${first} hasn't opened CampusLoop since messaging started, so there's no secure way to reach them yet. Check back soon.`;
    }

    el.input.disabled = disabled;
    el.offerButton.disabled = disabled;
    el.meetupButton.disabled = disabled;
    el.send.disabled = disabled || !el.input.value.trim();
    el.note.textContent = note;

    const changed = blocker === "changed" && !conversation.blocked;
    el.trust.classList.toggle("d-none", !changed);
    if (changed) {
        const info = state.client.trustFor(conversation.id);
        el.trustText.textContent = info && info.ownChanged && !info.contactChanged
            ? "The keys for your own account changed on another browser. Sending is paused until you review them."
            : `${first}'s security keys changed. Sending is paused until you review them.`;
    }
    renderQuick();
}

const COMPOSER_MAX_PX = 160; // about six lines

function autosize() {
    el.input.style.height = "auto";
    const borders = el.input.offsetHeight - el.input.clientHeight;
    const wanted = el.input.scrollHeight + borders;
    el.input.style.height = `${Math.min(wanted, COMPOSER_MAX_PX)}px`;
    el.input.style.overflowY = wanted > COMPOSER_MAX_PX ? "auto" : "hidden";
}

function updateCounter() {
    const counter = fmt.counterText(el.input.value.length, MAX_PLAINTEXT_CHARS);
    el.counter.textContent = counter ? counter.text : "";
    el.counter.classList.toggle("is-over", Boolean(counter && counter.over));
}

function renderQuick() {
    const conversation = active();
    const thread = state.thread;
    // Conversation starters: only until you've said something yourself.
    const count = thread ? thread.messages.size + state.outbox.pendingFor(thread.id).length : 0;
    const spoke = Boolean(thread) && (state.outbox.pendingFor(thread.id).length > 0
        || [...thread.messages.values()].some(m => m.senderUid === state.me));
    const show = Boolean(conversation && thread && thread.loaded && !el.input.disabled && !el.input.value
        && !spoke && count < QUICK_REPLY_UNTIL);
    if (show && el.quick.childElementCount) {
        el.quick.classList.remove("d-none");
        return;
    }
    el.quick.classList.toggle("d-none", !show);
    el.quick.replaceChildren(...(show ? fmt.quickReplies(conversation.myRole) : []).map(function (text) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chat-chip";
        chip.textContent = text;
        chip.addEventListener("click", function () {
            el.input.value = text;
            onInput();
            el.input.focus();
            el.input.setSelectionRange(text.length, text.length);
        });
        return chip;
    }));
}

function onInput() {
    autosize();
    updateCounter();
    el.send.disabled = el.input.disabled || !el.input.value.trim();
    renderQuick();
    const conversation = active();
    if (!conversation || !el.input.value) return;
    const now = Date.now();
    if (now - state.lastTypingSent > TYPING_SEND_MS && state.connection.connected) {
        state.lastTypingSent = now;
        state.connection.invoke("Typing", conversation.id).catch(() => { });
    }
}

function sendCurrent() {
    const conversation = active();
    const text = el.input.value.trim();
    if (!conversation || !text || el.input.disabled || text.length > MAX_PLAINTEXT_CHARS) return;

    el.input.value = "";
    state.drafts.delete(conversation.id);
    autosize();
    updateCounter();
    el.send.disabled = true;

    queueMessage(conversation, text, null);
    el.input.focus();
}

function queueMessage(conversation, text, payload) {
    conversation.preview = { mine: true, text };
    conversation.lastAt = new Date();
    state.outbox.add(conversation.id, text, fmt.newClientMessageId(), payload);
    scrollToBottom(true);
    renderList();
    renderQuick();
}

// ---- sending (called by the outbox, possibly again after a reconnect) ----------------------

async function sendItem(item) {
    const conversation = state.conversations.get(item.conversationId);
    if (!conversation) throw sendError("fatal", "This conversation is no longer available.");
    if (!state.client.trustFor(conversation.id)) await state.client.refreshDevices(conversation);

    const blocker = state.client.sendBlocker(conversation.id);
    if (blocker === "changed") throw sendError("fatal", "Review the new security keys, then retry.");
    if (blocker === "no-devices") throw sendError("fatal", "They haven't set up messaging yet.");

    for (let attempt = 0; ; attempt++) {
        const envelope = await state.client.encrypt(conversation, item.clientMessageId, item.payload || item.text);
        try {
            return await state.connection.invoke(
                "SendMessage", conversation.id, item.clientMessageId, state.client.device.deviceId, envelope);
        } catch (error) {
            // Someone's device list changed since we looked (e.g. they removed a browser). Look again once.
            if (attempt === 0 && /unknown device/i.test(String(error && error.message))) {
                await state.client.refreshDevices(conversation);
                if (state.activeId === conversation.id) updateComposer();
                continue;
            }
            throw error;
        }
    }
}

function onOutboxChange(item) {
    const conversation = state.conversations.get(item.conversationId);
    const thread = state.thread && state.thread.id === item.conversationId ? state.thread : null;

    if (item.status === "sent" && item.seq) {
        state.client.remember(item.conversationId, item.seq, item.text, item.payload);
        if (thread && !thread.messages.has(item.seq)) {
            thread.messages.set(item.seq, {
                seq: item.seq,
                senderUid: state.me,
                clientMessageId: item.clientMessageId,
                createdAt: item.createdAt,
                at: fmt.parseServerDate(item.createdAt),
                result: state.client.cached(item.conversationId, item.seq)
            });
        }
        if (conversation && (!conversation.lastMessage || conversation.lastMessage.seq < item.seq)) {
            conversation.lastMessage = { seq: item.seq, senderUid: state.me, envelope: null, createdAt: item.createdAt };
            conversation.lastAt = fmt.parseServerDate(item.createdAt);
            conversation.preview = { mine: true, text: item.text };
            renderList();
        }
    }
    if (item.status === "failed" && conversation && /can't message this person/i.test(item.error || "")) {
        conversation.blocked = true;
        if (thread) updateComposer();
    }
    if (thread) {
        const stick = nearBottom();
        renderThread();
        if (stick) scrollToBottom(false);
    }
}

// ---- live events ------------------------------------------------------------------------------

async function onMessageReceived(message) {
    const conversation = state.conversations.get(message.conversationId);
    if (!conversation) {
        scheduleListRefresh(); // someone started a new conversation with us
        return;
    }
    const mine = message.senderUid === state.me;
    if (mine) state.outbox.acknowledge(message.clientMessageId, { seq: message.seq, createdAt: message.createdAt });

    const thread = state.thread && state.thread.id === conversation.id ? state.thread : null;
    if (thread && !thread.messages.has(message.seq)) {
        const entry = { ...message, at: fmt.parseServerDate(message.createdAt), result: null };
        thread.messages.set(message.seq, entry);
        entry.result = await state.client.decrypt(conversation, entry);
    }

    if (!conversation.lastMessage || conversation.lastMessage.seq <= message.seq) {
        conversation.lastMessage = {
            seq: message.seq, senderUid: message.senderUid, envelope: message.envelope, createdAt: message.createdAt
        };
        conversation.lastAt = fmt.parseServerDate(message.createdAt);
        await updatePreview(conversation);
    }

    let seen = false;
    if (thread && state.thread === thread) {
        const stick = nearBottom();
        seen = stick && threadVisible();
        renderThread();
        if (!mine) {
            clearTyping();
            if (!stick) el.newPill.classList.remove("d-none");
        }
        if (stick) scrollToBottom(true);
    }
    if (!mine && !seen) {
        conversation.unread = (conversation.unread || 0) + 1;
    }
    markReadIfVisible();
    renderList();
    updateUnread();
}

function clearTyping() {
    clearTimeout(state.typingTimer);
    el.typing.textContent = "";
}

function onTyping(event) {
    const conversation = active();
    if (!conversation || event.conversationId !== conversation.id || event.uid !== conversation.otherUid) return;
    el.typing.textContent = `${firstNameOf(conversation)} is typing…`;
    clearTimeout(state.typingTimer);
    state.typingTimer = setTimeout(clearTyping, TYPING_SHOW_MS);
}

function onReadUpTo(event) {
    const conversation = state.conversations.get(event.conversationId);
    if (!conversation) return;
    conversation.otherReadSeq = Math.max(Number(conversation.otherReadSeq) || 0, Number(event.seq) || 0);
    if (conversation.id === state.activeId) renderThread();
}

async function resync() {
    try {
        await loadConversations();
    } catch (error) {
        return;
    }
    const conversation = active();
    const thread = state.thread;
    if (!conversation || !thread || !thread.loaded) return;
    try {
        const [page] = await Promise.all([getMessages(thread.id, null, PAGE_SIZE), refreshTrust(conversation)]);
        if (state.thread !== thread) return;
        addMessages(page);
        await decryptThread(conversation);
        const stick = nearBottom();
        renderThread();
        if (stick) scrollToBottom(false);
        markReadIfVisible();
    } catch (error) { /* next reconnect tries again */ }
}

function onConnectionState(next) {
    const messages = {
        offline: "You're offline. Messages will send when you're back.",
        reconnecting: "Reconnecting…"
    };
    el.connection.textContent = messages[next] || "";
    el.connection.classList.toggle("d-none", !messages[next]);

    if (next !== "connected") return;
    const first = !state.connectedOnce;
    state.connectedOnce = true;
    state.outbox.flush();
    for (const conversation of state.conversations.values()) {
        if (conversation.readPending) sendRead(conversation);
    }
    if (!first) resync();
}

// ---- safety number, report, block -----------------------------------------------------------

function modal(element) {
    return globalThis.bootstrap.Modal.getOrCreateInstance(element);
}

async function fillSafety() {
    const conversation = active();
    if (!conversation) return;
    const first = firstNameOf(conversation);
    const { number, verified, info } = await state.client.safety(conversation);
    state.safetyNumber = number;
    const changed = info.contactChanged || info.ownChanged;

    el.safetyChanged.classList.toggle("d-none", !changed);
    el.safetyChanged.textContent = info.contactChanged
        ? `${first}'s keys changed since you last talked. That usually means they cleared their browser or signed in somewhere new, but it could also mean someone is trying to listen in. Compare the number below with ${first} before accepting.`
        : "Your own account's keys changed on another browser. If that wasn't you, change your password.";
    el.safetyIntro.textContent = `Compare this number with ${first} when you meet to swap the book. If it matches, nobody is reading your chat.`;
    const groups = number.split(" ");
    el.safetyNumber.textContent = `${groups.slice(0, 3).join(" ")}
${groups.slice(3).join(" ")}`;
    el.safetyState.textContent = verified ? "✓ You verified this number." : "Not verified yet.";
    el.safetyState.classList.toggle("text-success", verified);

    el.safetyAccept.classList.toggle("d-none", !changed);
    el.safetyVerify.classList.toggle("d-none", changed);
    el.safetyVerify.disabled = verified;
    el.safetyVerify.textContent = verified ? "Verified" : "Mark as verified";
}

async function openSafety() {
    if (!active()) return;
    try {
        await fillSafety();
        modal(el.safetyModal).show();
    } catch (error) {
        showAlert("Couldn't load the encryption details. Check your connection and try again.");
    }
}

el.safetyVerify.addEventListener("click", async function () {
    const conversation = active();
    if (!conversation || !state.safetyNumber) return;
    await state.client.markVerified(conversation, state.safetyNumber);
    await fillSafety();
    renderLock();
});

el.safetyAccept.addEventListener("click", async function () {
    const conversation = active();
    if (!conversation) return;
    el.safetyAccept.disabled = true;
    try {
        await state.client.acceptKeys(conversation);
        const thread = state.thread;
        thread.notices = thread.notices.filter(text => text !== noticeText("contact-changed", conversation));
        // Messages that failed against the old keys get another try.
        for (const message of thread.messages.values()) {
            if (message.result && !message.result.ok) message.result = null;
        }
        await decryptThread(conversation);
        await updatePreview(conversation);
        renderList();
        renderThread();
        updateComposer();
        renderLock();
        await fillSafety();
        state.outbox.flush();
    } finally {
        el.safetyAccept.disabled = false;
    }
});

function buildEvidence() {
    const thread = state.thread;
    const items = [...thread.messages.values()]
        .filter(m => m.result && m.result.ok && m.result.messageKey && m.envelope)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, REPORT_MESSAGES)
        .map(m => ({ seq: m.seq, senderUid: m.senderUid, envelope: m.envelope, messageKey: m.result.messageKey }));
    let evidence = JSON.stringify(items);
    while (evidence.length > REPORT_MAX_CHARS && items.length) {
        items.pop();
        evidence = JSON.stringify(items);
    }
    return items.length ? evidence : "";
}

// ---- offers and meetups ----------------------------------------------------------------------

let cardKind = "offer";

function openCardModal(kind) {
    const conversation = active();
    if (!conversation || el.input.disabled) return;
    cardKind = kind;
    el.cardForm.reset();
    el.cardError.classList.add("d-none");
    el.cardTitle.textContent = kind === "offer" ? "Make an offer" : "Suggest a meetup";
    el.cardOffer.classList.toggle("d-none", kind !== "offer");
    el.cardMeetup.classList.toggle("d-none", kind !== "meetup");
    modal(el.cardModal).show();
}

el.offerButton.addEventListener("click", () => openCardModal("offer"));
el.meetupButton.addEventListener("click", () => openCardModal("meetup"));
el.cardModal.addEventListener("shown.bs.modal", function () {
    (cardKind === "offer" ? el.cardAmount : el.cardPlace).focus();
});
el.cardForm.addEventListener("submit", function (event) {
    event.preventDefault();
    const conversation = active();
    if (!conversation) return;
    const built = cardKind === "offer"
        ? buildOffer(el.cardAmount.value, el.cardNote.value)
        : buildMeetup(el.cardPlace.value, el.cardWhen.value, el.cardNote.value);
    if (!built.ok) {
        el.cardError.textContent = built.error;
        el.cardError.classList.remove("d-none");
        return;
    }
    modal(el.cardModal).hide();
    queueMessage(conversation, payloadText(built.payload), built.payload);
});

el.reportForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const conversation = active();
    if (!conversation || !el.reportReason.value) return;
    const details = el.reportDetails.value.trim();
    const reason = `${el.reportReason.value}${details ? `: ${details}` : ""}`.slice(0, 500);
    const evidence = el.reportAttach.checked ? buildEvidence() : "";

    el.reportSubmit.disabled = true;
    el.reportError.classList.add("d-none");
    try {
        await reportConversation(conversation.id, reason, evidence);
        modal(el.reportModal).hide();
        el.reportForm.reset();
        if (state.thread) {
            state.thread.notices.push("Thanks. Your report was sent to the CampusLoop team.");
            renderThread();
            scrollToBottom(true);
        }
    } catch (error) {
        el.reportError.textContent = error.message || "Couldn't send the report. Try again.";
        el.reportError.classList.remove("d-none");
    } finally {
        el.reportSubmit.disabled = false;
    }
});

el.blockConfirm.addEventListener("click", async function () {
    const conversation = active();
    if (!conversation) return;
    el.blockConfirm.disabled = true;
    el.blockError.classList.add("d-none");
    try {
        await blockUser(conversation.otherUid);
        for (const other of state.conversations.values()) {
            if (other.otherUid === conversation.otherUid) {
                other.blocked = true;
                other.blockedByMe = true;
            }
        }
        modal(el.blockModal).hide();
        renderHeader(conversation);
        updateComposer();
        renderList();
    } catch (error) {
        el.blockError.textContent = error.message || "Couldn't block. Try again.";
        el.blockError.classList.remove("d-none");
    } finally {
        el.blockConfirm.disabled = false;
    }
});

// ---- wiring -----------------------------------------------------------------------------------

function wireEvents() {
    el.search.addEventListener("input", function () {
        state.search = el.search.value;
        renderList();
    });
    el.filterClear.addEventListener("click", function () {
        state.listingFilter = null;
        history.replaceState(null, "", currentUrl());
        renderList();
    });
    el.back.addEventListener("click", closeThread);

    el.form.addEventListener("submit", function (event) {
        event.preventDefault();
        sendCurrent();
    });
    el.input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            sendCurrent();
        }
    });
    el.input.addEventListener("input", onInput);

    el.scroll.addEventListener("scroll", function () {
        if (el.scroll.scrollTop < LOAD_OLDER_PX) loadOlder();
        if (nearBottom()) {
            el.newPill.classList.add("d-none");
            markReadIfVisible();
        }
    }, { passive: true });
    el.newPill.addEventListener("click", function () {
        scrollToBottom(true);
        markReadIfVisible();
    });

    el.log.addEventListener("click", function (event) {
        const button = event.target.closest("button[data-action]");
        if (!button) return;
        if (button.dataset.action === "retry") state.outbox.retry(button.dataset.id);
        if (button.dataset.action === "discard") state.outbox.discard(button.dataset.id);
        el.input.focus();
    });

    el.introClose.addEventListener("click", function () {
        localStorage.setItem(`campusloop.chat.intro.${state.me}`, "1");
        el.intro.classList.add("d-none");
        el.input.focus();
    });

    el.lock.addEventListener("click", openSafety);
    el.menuSafety.addEventListener("click", openSafety);
    el.trustReview.addEventListener("click", openSafety);
    el.menuReport.addEventListener("click", function () {
        if (!active()) return;
        el.reportError.classList.add("d-none");
        modal(el.reportModal).show();
    });
    el.menuBlock.addEventListener("click", function () {
        const conversation = active();
        if (!conversation) return;
        el.blockText.textContent = `${conversation.name || "They"} won't be able to message you, and you won't be able to message them. Your existing conversations stay visible to you. This can't be undone yet.`;
        el.blockConfirm.textContent = `Block ${firstNameOf(conversation)}`;
        el.blockError.classList.add("d-none");
        modal(el.blockModal).show();
    });

    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState !== "visible") return;
        markReadIfVisible();
        if (state.connection && !state.connection.connected) state.connection.start();
    });
    wide.addEventListener("change", markReadIfVisible);

    // Keep "5m" style times fresh.
    setInterval(renderList, 60 * 1000);
}

// ---- start ------------------------------------------------------------------------------------

async function main() {
    const { user, profile } = await requireUser();
    state.me = user.uid;
    state.myRole = profile.role;

    let verified;
    try {
        verified = await emailIsVerified(user);
    } catch (error) {
        showGate("Messages couldn't start", friendlyError(error), [{ label: "Try again", primary: true, onClick: () => window.location.reload() }]);
        return;
    }
    if (!verified) {
        showVerifyGate(user);
        return;
    }

    let device;
    try {
        device = await ensureRegisteredDevice(user.uid);
    } catch (error) {
        const storage = error && /indexeddb|database|storage/i.test(`${error.name} ${error.message}`);
        showGate(
            "Messages couldn't start",
            storage
                ? "This browser won't let CampusLoop store encryption keys (private windows often block this). Try a normal window."
                : (error.message || "Something went wrong setting up encryption."),
            [{ label: "Try again", primary: true, onClick: () => window.location.reload() }]
        );
        return;
    }

    state.client = new ChatClient(user.uid, device);
    state.connection = createConnection({
        accessTokenFactory: () => idToken(),
        handlers: { MessageReceived: onMessageReceived, Typing: onTyping, ReadUpTo: onReadUpTo },
        onStateChange: onConnectionState
    });
    state.outbox = new Outbox({
        send: sendItem,
        isOnline: () => state.connection.connected,
        onChange: onOutboxChange
    });
    wireEvents();
    state.connection.start();

    const params = new URLSearchParams(window.location.search);
    state.listingFilter = params.get("listing");
    const bookId = params.get("book");
    let openId = params.get("c");

    try {
        if (bookId) {
            const { id } = await openConversation(bookId);
            openId = id;
        }
    } catch (error) {
        showAlert(error.message || "Couldn't start that conversation.");
    }

    try {
        await loadConversations();
    } catch (error) {
        showGate("Messages couldn't load", error.message || "Check your connection and try again.",
            [{ label: "Try again", primary: true, onClick: () => window.location.reload() }]);
        return;
    }
    showShell();

    if (openId && state.conversations.has(openId)) {
        await openThread(openId, { focus: Boolean(bookId) });
    } else {
        history.replaceState(null, "", currentUrl());
    }
}

main();
