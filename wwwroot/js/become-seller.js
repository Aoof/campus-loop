import { db, ref, update } from "./firebase.js";
import { requireUser, friendlyError } from "./session.js";

const button = document.getElementById("become-seller");
const error = document.getElementById("become-seller-error");

const { user, profile } = await requireUser();

// Already a seller: nothing to do here.
if (profile.role === "Seller") window.location.replace("/Seller/Index");

button.addEventListener("click", async function () {
    button.disabled = true;
    error.classList.add("d-none");
    try {
        // One multi-path write, with the whole public profile: accounts that predate publicProfiles
        // get one now, and the upgrade can't stop half way.
        await update(ref(db), {
            [`users/${user.uid}/role`]: "Seller",
            [`publicProfiles/${user.uid}`]: {
                fullName: String(profile.fullName || "").slice(0, 80),
                role: "Seller"
            }
        });
        window.location.replace("/Seller/Index");
    } catch (firebaseError) {
        error.textContent = friendlyError(firebaseError);
        error.classList.remove("d-none");
        button.disabled = false;
    }
});
