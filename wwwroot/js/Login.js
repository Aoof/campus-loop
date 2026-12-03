import {
    auth,
    db,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    ref,
    set,
    signOut
} from "./firebase.js";
import { friendlyError, dashboardFor, currentUser, readProfile, revealGatedContent } from "./session.js";

const form = document.getElementById("login-form");
const error = document.getElementById("error");
const resetPanel = document.getElementById("password-reset-panel");
const resetForm = document.getElementById("reset-password-form");
const resetEmail = document.getElementById("reset-email");
const resetError = document.getElementById("reset-error");
const resetSuccess = document.getElementById("reset-success");
const resetButton = document.getElementById("send-reset-email");

function showResetError(message) {
    resetError.textContent = message;
    resetError.classList.remove("d-none");
    resetSuccess.classList.add("d-none");
}

function showResetSuccess(message) {
    resetSuccess.textContent = message;
    resetSuccess.classList.remove("d-none");
    resetError.classList.add("d-none");
}

document.getElementById("show-reset-form").addEventListener("click", function () {
    resetPanel.classList.remove("d-none");
    resetEmail.value = form.elements["Email"].value.trim();
    resetEmail.focus();
});

document.getElementById("hide-reset-form").addEventListener("click", function () {
    resetPanel.classList.add("d-none");
    resetError.classList.add("d-none");
    resetSuccess.classList.add("d-none");
});

resetForm.addEventListener("submit", async function (event) {
    event.preventDefault();

    const email = resetEmail.value.trim();
    if (!email || !resetEmail.checkValidity()) {
        resetEmail.reportValidity();
        return;
    }

    resetButton.disabled = true;
    try {
        await sendPasswordResetEmail(auth, email);
        showResetSuccess("If an account exists for that email address, a password reset link has been sent.");
    } catch (firebaseError) {
        if (firebaseError.code === "auth/user-not-found") {
            showResetSuccess("If an account exists for that email address, a password reset link has been sent.");
        } else {
            showResetError(friendlyError(firebaseError));
        }
    } finally {
        resetButton.disabled = false;
    }
});

function showError(message) {
    error.textContent = message;
    error.classList.remove("d-none");
}

form.addEventListener("submit", async function (event) {
    event.preventDefault();

    const email = form.elements["Email"].value.trim();
    const password = form.elements["Password"].value;

    if (!email || !password) {
        showError("Please enter your email and password.");
        return;
    }

    const submitButton = form.querySelector("button[type=submit]");
    submitButton.disabled = true;
    error.classList.add("d-none");

    try {
        const credential = await signInWithEmailAndPassword(auth, email, password);
        const user = credential.user;

        const profile = await readProfile(user.uid);

        if (!profile) {
            await signOut(auth);
            showError("Your user profile was not found.");
            return;
        }

        if (profile.role !== "Buyer" && profile.role !== "Seller") {
            await signOut(auth);
            showError("Your account role is invalid.");
            return;
        }

        // Accounts created before public profiles existed get one on next login.
        try {
            await set(ref(db, `publicProfiles/${user.uid}`), {
                fullName: profile.fullName || "",
                role: profile.role
            });
        } catch (profileError) { }

        window.location.href = dashboardFor(profile.role);
    } catch (firebaseError) {
        showError(friendlyError(firebaseError));
    } finally {
        submitButton.disabled = false;
    }
});

// Already signed in (e.g. a returning visitor)? Go straight to the dashboard instead of showing the form.
const existing = await currentUser();
if (existing) {
    try {
        const profile = await readProfile(existing.uid);
        if (profile && (profile.role === "Buyer" || profile.role === "Seller")) {
            window.location.replace(dashboardFor(profile.role));
            await new Promise(function () { });
        }
        await signOut(auth);
        showError("Your user profile was not found.");
    } catch (firebaseError) {
        showError(friendlyError(firebaseError));
    }
}
if (new URLSearchParams(window.location.search).get("reason") === "profile" && !existing) {
    showError("Your user profile was not found. Please contact support or register again.");
}
revealGatedContent();
