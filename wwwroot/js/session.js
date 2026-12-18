import { auth, db, onAuthStateChanged, get, ref, signOut } from "./firebase.js";
import { safeReturnUrl, loginUrlFor } from "./return-url.js";

const dashboards = { Buyer: "/Buyer/Index", Seller: "/Seller/Index" };

const authReady = new Promise(function (resolve) {
    const stop = onAuthStateChanged(auth, function (user) {
        stop();
        resolve(user);
    });
});

const friendlyMessages = {
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/wrong-password": "Incorrect email or password.",
    "auth/user-not-found": "Incorrect email or password.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/email-already-in-use": "An account with that email already exists.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
    "auth/network-request-failed": "Network problem. Check your connection and try again.",
    "PERMISSION_DENIED": "You don't have permission to do that."
};

// jQuery Validation (loaded on the login and register pages) shows inline messages; ask it first so
// an invalid form doesn't also raise the generic alert. Falls back to the browser's own checks.
export function formIsValid(form) {
    const jq = window.jQuery;
    if (jq && jq.fn && typeof jq.fn.valid === "function") return jq(form).valid();
    return form.checkValidity();
}

export function friendlyError(error) {
    const code = (error && error.code) || "";
    if (friendlyMessages[code]) return friendlyMessages[code];
    if (/permission[_ ]denied/i.test((error && error.message) || "")) {
        return friendlyMessages.PERMISSION_DENIED;
    }
    return "Something went wrong. Please try again.";
}

// replace(), not href=: the guarded page must not stay in history, or Back would bounce the
// visitor straight to the login page again.
function redirect(url) {
    window.location.replace(url);
    return new Promise(function () { });
}

// The page the visitor was on, as a path, so login can bring them back to it.
function currentPath() {
    return window.location.pathname + window.location.search + window.location.hash;
}

// Where to go after signing in: the page they were sent from, else their dashboard.
export function landingUrl(role) {
    const requested = safeReturnUrl(new URLSearchParams(window.location.search).get("returnUrl"));
    return requested || dashboardFor(role);
}

// For the login and register pages. A visitor who is already signed in goes straight on.
// Resolves only when they should stay on the page: { user: null } when signed out, or
// { user, profile: null } / { user, error } when the session needs the page to explain a problem.
export async function redirectIfSignedIn() {
    const user = await authReady;
    if (!user) return { user: null };
    try {
        const profile = await readProfile(user.uid);
        if (profile && dashboards[profile.role]) return redirect(landingUrl(profile.role));
        return { user, profile: null };
    } catch (error) {
        return { user, error };
    }
}

// Resolves with { user, profile } or redirects (and never resolves).
// Pass { role: "Seller" } to restrict a page to sellers; every signed-in user may use buyer pages.
export async function requireUser(options) {
    const role = options && options.role;
    const user = await authReady;
    if (!user) return redirect(loginUrlFor(currentPath()));

    let profile;
    try {
        profile = await readProfile(user.uid);
    } catch (error) {
        // A failed read is not "no profile": don't bounce a signed-in user to the login page.
        return showLoadError(friendlyError(error));
    }
    // Signed in but no usable profile: end the session so the login page can explain it.
    if (!profile || !dashboards[profile.role]) {
        try { await signOut(auth); } catch (error) { }
        return redirect("/User/Login?reason=profile");
    }
    // Sellers can also buy, so only seller-only pages turn anyone away.
    if (role === "Seller" && profile.role !== "Seller") return redirect("/Seller/Join");

    // Leave the page if the user signs out (e.g. in another tab).
    onAuthStateChanged(auth, function (current) {
        if (!current) window.location.replace("/User/Login");
    });

    revealGatedContent();
    return { user, profile };
}

export function revealGatedContent() {
    document.querySelectorAll("[data-auth-gate]").forEach(function (element) {
        element.removeAttribute("data-auth-gate");
    });
}

// Reads users/{uid}, retrying once; resolves null only when the node really doesn't exist.
export async function readProfile(uid) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const snapshot = await get(ref(db, `users/${uid}`));
            return snapshot.exists() ? snapshot.val() : null;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError;
}

function showLoadError(message) {
    const alert = document.createElement("div");
    alert.className = "alert alert-danger page-narrow my-4";
    alert.setAttribute("role", "alert");
    alert.append(`${message} `);
    const retry = document.createElement("a");
    retry.href = window.location.href;
    retry.textContent = "Try again";
    alert.append(retry);
    document.querySelector("main")?.replaceWith(alert);
    return new Promise(function () { });
}

// Fresh Firebase ID token (the SDK refreshes it automatically when it is close to expiring).
export async function idToken() {
    const user = await authReady;
    if (!user) throw new Error("Not signed in.");
    return user.getIdToken();
}

// fetch() with the signed-in user's token, for the server's [Authorize]d endpoints.
export async function apiFetch(url, init) {
    const options = init || {};
    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${await idToken()}`);
    return fetch(url, { ...options, headers });
}

export async function currentUser() {
    return authReady;
}

export function dashboardFor(role) {
    return dashboards[role] || "/User/Login";
}

// Campus lab computers are shared, so signing out offers to remove this browser's chat keys
// (default: yes). Keeping them lets the same person read their messages here next time.
async function offerToRemoveChatKeys(user) {
    try {
        const keystore = await import("./chat/keystore.js");
        const device = await keystore.getDevice(user.uid);
        if (!device) return;
        const remove = window.confirm(
            "Remove your chat keys from this browser?\n\n" +
            "Choose OK on a shared or lab computer. Choose Cancel on your own device to keep reading your messages here.");
        if (!remove) return;
        try {
            const chat = await import("./chat/api.js");
            await chat.removeDevice(device.deviceId);
        } catch (error) { /* offline: the keys are still wiped locally */ }
        await keystore.wipeUser(user.uid);
    } catch (error) {
        // IndexedDB unavailable; nothing stored to remove.
    }
}

export async function logout() {
    const user = auth.currentUser;
    if (user) {
        await offerToRemoveChatKeys(user);
        sessionStorage.removeItem(`campusloop.chatDevice.${user.uid}`);
    }
    await signOut(auth);
    window.location.replace("/User/Login");
}

export function formatPrice(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "";
    return new Intl.NumberFormat(undefined, { style: "currency", currency: "CAD" }).format(number);
}
