import {
    auth,
    db,
    onAuthStateChanged,
    get,
    ref,
    signOut
} from "./firebase.js";

const sellerName = document.getElementById("seller-name");
const error = document.getElementById("seller-dashboard-error");
const logoutButton = document.getElementById("seller-logout");

function showError(message) {
    error.textContent = message;
    error.classList.remove("d-none");
}

onAuthStateChanged(auth, async function (user) {
    if (!user) {
        window.location.href = "/User/Login";
        return;
    }

    sellerName.textContent = user.displayName || (user.email ? user.email.split("@")[0] : "Seller");

    try {
        const snapshot = await get(ref(db, `users/${user.uid}`));
        if (snapshot.exists() && snapshot.val().fullName) {
            sellerName.textContent = snapshot.val().fullName;
        }
    } catch (firebaseError) {
        showError(`Could not load your profile: ${firebaseError.message}`);
    }
});

logoutButton.addEventListener("click", async function () {
    logoutButton.disabled = true;
    try {
        await signOut(auth);
        window.location.href = "/User/Login";
    } catch (firebaseError) {
        showError(`Could not log out: ${firebaseError.message}`);
        logoutButton.disabled = false;
    }
});
