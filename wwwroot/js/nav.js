import { auth, db, onAuthStateChanged, get, ref, signOut } from "./firebase.js";

const guest = document.querySelectorAll("[data-nav-guest]");
const member = document.querySelectorAll("[data-nav-member]");
const dashboard = document.getElementById("nav-dashboard");
const logoutButton = document.getElementById("nav-logout");

function show(elements, visible) {
    elements.forEach(function (element) {
        element.classList.toggle("d-none", !visible);
    });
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
});

logoutButton.addEventListener("click", async function () {
    logoutButton.disabled = true;
    try {
        await signOut(auth);
        window.location.href = "/User/Login";
    } catch (error) {
        logoutButton.disabled = false;
    }
});
