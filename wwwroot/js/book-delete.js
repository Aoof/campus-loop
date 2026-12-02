import {
    db,
    ref,
    get,
    remove
} from "./firebase.js";
import { requireUser, friendlyError } from "./session.js";

const form = document.getElementById("delete-book-form");
const error = document.getElementById("error");
const id = form.dataset.id;
const submitButton = form.querySelector("button[type=submit]");

function showError(text) {
    error.textContent = text;
    error.classList.remove("d-none");
}

let allowed = false;
submitButton.disabled = true;

form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!allowed) return;

    submitButton.disabled = true;
    try {
        await remove(ref(db, `books/${id}`));
        sessionStorage.setItem("bookMessage", "Listing deleted successfully.");
        window.location.href = "/Seller/Listings";
    } catch (firebaseError) {
        showError(friendlyError(firebaseError));
        submitButton.disabled = false;
    }
});

const { user } = await requireUser({ role: "Seller" });

try {
    const snapshot = await get(ref(db, `books/${id}`));
    if (!snapshot.exists()) {
        showError("Listing not found.");
    } else {
        const book = snapshot.val();
        if (book.sellerId !== user.uid) {
            showError("You can only delete listings that you own.");
        } else {
            document.getElementById("book-title").textContent =
                `${book.title} (${book.edition || "No edition specified"})`;

            if (book.imageUrl) {
                const image = document.getElementById("book-image");
                image.src = book.imageUrl;
                image.alt = book.title;
                image.classList.remove("d-none");
            }

            allowed = true;
            submitButton.disabled = false;
        }
    }
} catch (firebaseError) {
    showError(friendlyError(firebaseError));
}
