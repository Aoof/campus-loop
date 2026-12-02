import { logout, requireUser } from "./session.js";

const buyerName = document.getElementById("buyer-name");
const error = document.getElementById("buyer-dashboard-error");
const logoutButton = document.getElementById("buyer-logout");

logoutButton.addEventListener("click", async function () {
    logoutButton.disabled = true;
    try {
        await logout();
    } catch (firebaseError) {
        error.textContent = "Could not log out. Please try again.";
        error.classList.remove("d-none");
        logoutButton.disabled = false;
    }
});

const { user, profile } = await requireUser({ role: "Buyer" });
buyerName.textContent = profile.fullName || (user.email ? user.email.split("@")[0] : "Buyer");
