import {
    auth,
    db,
    createUserWithEmailAndPassword,
    sendEmailVerification,
    deleteUser,
    ref,
    update
} from "./firebase.js";
import { friendlyError, formIsValid, dashboardFor, redirectIfSignedIn, revealGatedContent } from "./session.js";

const form = document.getElementById("register-form");
const error = document.getElementById("error");
const success = document.getElementById("success");
const continueLink = document.getElementById("continue-link");

function showError(message) {
    error.textContent = message;
    error.classList.remove("d-none");
    success.classList.add("d-none");
}

function showSuccess(message) {
    success.textContent = message;
    success.classList.remove("d-none");
    error.classList.add("d-none");
}

form.addEventListener("submit", async function (event) {
    event.preventDefault();

    // Invalid fields already show their own inline message; don't send anything to Firebase.
    if (!formIsValid(form)) return;

    const fullName = form.elements["FullName"].value.trim();
    const email = form.elements["Email"].value.trim();
    const password = form.elements["Password"].value;
    const confirmPassword = form.elements["ConfirmPassword"].value;
    const role = form.elements["Role"].value;

    if (!fullName || !email || !password || !confirmPassword || !role) {
        showError("Please complete all registration fields.");
        return;
    }

    if (fullName.length > 80) {
        showError("Full name must be 80 characters or fewer.");
        return;
    }

    if (password.length < 6) {
        showError("Password must be at least 6 characters.");
        return;
    }

    if (password !== confirmPassword) {
        showError("Passwords do not match.");
        return;
    }

    if (role !== "Buyer" && role !== "Seller") {
        showError("Please select a valid account type.");
        return;
    }

    const submitButton = form.querySelector("button[type=submit]");
    submitButton.disabled = true;

    let user = null;
    try {
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        user = credential.user;

        // One multi-path write: both profile nodes are created together or not at all.
        await update(ref(db), {
            [`users/${user.uid}`]: {
                id: user.uid,
                fullName: fullName,
                email: email,
                role: role,
                createdAt: new Date().toISOString()
            },
            [`publicProfiles/${user.uid}`]: {
                fullName: fullName,
                role: role
            }
        });

        try {
            await sendEmailVerification(user);
        } catch (verificationError) {
            // Not fatal: the account works, verification can be resent later.
        }

        showSuccess("Account created. Check your email to verify your address.");

        // Stay here so the message can be read; the visitor is already signed in.
        form.classList.add("d-none");
        continueLink.href = dashboardFor(role);
        continueLink.classList.remove("d-none");
        continueLink.focus();
    } catch (firebaseError) {
        if (user) {
            // Profile write failed: remove the half-created account so the email can be reused.
            try { await deleteUser(user); } catch (cleanupError) { }
        }
        showError(friendlyError(firebaseError));
        submitButton.disabled = false;
    }
});

// Already signed in? There is nothing to register; go to the dashboard.
await redirectIfSignedIn();
revealGatedContent();
