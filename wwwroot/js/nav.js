import { auth, db, onAuthStateChanged, get, ref } from "./firebase.js";
import { logout } from "./session.js";

const guest = document.querySelectorAll("[data-nav-guest]");
const member = document.querySelectorAll("[data-nav-member]");
const dashboard = document.getElementById("nav-dashboard");
const messagesLink = document.getElementById("nav-messages");
const unreadBadge = document.getElementById("nav-unread");
const logoutButton = document.getElementById("nav-logout");
const onMessagesPage = window.location.pathname.toLowerCase().startsWith("/messages");

let unreadFromPage = false;

function show(elements, visible) {
    elements.forEach(function (element) {
        element.classList.toggle("d-none", !visible);
    });
}

function setUnread(count) {
    unreadBadge.replaceChildren();
    unreadBadge.classList.toggle("d-none", !count);
    if (!count) return;
    const hidden = document.createElement("span");
    hidden.className = "visually-hidden";
    hidden.textContent = count === 1 ? " unread conversation" : " unread conversations";
    unreadBadge.append(String(count), hidden);
}

// The Messages page knows the live count; it tells us through this event.
window.addEventListener("campusloop:unread", function (event) {
    unreadFromPage = true;
    setUnread(event.detail.count);
});

if (onMessagesPage) {
    messagesLink.classList.add("active", "fw-semibold");
    messagesLink.setAttribute("aria-current", "page");
}

// Chat needs a verified email; for everyone else the badge just stays hidden.
async function loadChatState(user) {
    if (!user.emailVerified) return;
    let chat;
    try {
        chat = await import("./chat/api.js");
    } catch (error) { return; /* offline or a stale cached module: the nav still works without chat */ }

    // Give this browser chat keys early, so buyers can message a seller who hasn't opened Messages yet.
    const flag = `campusloop.chatDevice.${user.uid}`;
    if (!onMessagesPage && !sessionStorage.getItem(flag)) {
        try {
            await chat.ensureRegisteredDevice(user.uid);
            sessionStorage.setItem(flag, "1");
        } catch (error) { /* Messages page will show the reason */ }
    }

    if (onMessagesPage || unreadFromPage) return;
    try {
        const conversations = await chat.listConversations();
        if (!unreadFromPage) setUnread(conversations.filter(c => c.unread > 0).length);
    } catch (error) { /* badge is optional */ }
}

onAuthStateChanged(auth, async function (user) {
    if (!user) {
        show(guest, true);
        show(member, false);
        return;
    }

    show(guest, false);
    show(member, true);

    try {
        const snapshot = await get(ref(db, `users/${user.uid}`));
        const role = snapshot.exists() ? snapshot.val().role : null;
        dashboard.href = role === "Seller" ? "/Seller/Index" : "/Buyer/Index";
    } catch (error) {
        dashboard.href = "/Buyer/Index";
    }

    loadChatState(user).catch(function () { /* the badge is optional */ });
});

logoutButton.addEventListener("click", async function () {
    logoutButton.disabled = true;
    try {
        await logout();
    } catch (error) {
        logoutButton.disabled = false;
    }
});
