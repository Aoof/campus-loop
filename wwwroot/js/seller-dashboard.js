import { logout, requireUser } from "./session.js";

const sellerName = document.getElementById("seller-name");
const error = document.getElementById("seller-dashboard-error");
const logoutButton = document.getElementById("seller-logout");

function showError(message) {
    error.textContent = message;
    error.classList.remove("d-none");
}

logoutButton.addEventListener("click", async function () {
    logoutButton.disabled = true;
    try {
        await logout();
    } catch (firebaseError) {
        showError("Could not log out. Please try again.");
        logoutButton.disabled = false;
    }
});

const { user, profile } = await requireUser({ role: "Seller" });
sellerName.textContent = profile.fullName || (user.email ? user.email.split("@")[0] : "Seller");
