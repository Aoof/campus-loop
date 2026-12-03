import { db, ref, set } from "./firebase.js";
import { requireUser, friendlyError } from "./session.js";

const button = document.getElementById("become-seller");
const error = document.getElementById("become-seller-error");

const { user, profile } = await requireUser();

// Already a seller: nothing to do here.
if (profile.role === "Seller") window.location.href = "/Seller/Index";

button.addEventListener("click", async function () {
    button.disabled = true;
    error.classList.add("d-none");
    try {
        await set(ref(db, `users/${user.uid}/role`), "Seller");
        await set(ref(db, `publicProfiles/${user.uid}/role`), "Seller");
        window.location.href = "/Seller/Index";
    } catch (firebaseError) {
        error.textContent = friendlyError(firebaseError);
        error.classList.remove("d-none");
        button.disabled = false;
    }
});
