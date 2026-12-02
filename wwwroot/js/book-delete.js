import {
    auth,
    db,
    onAuthStateChanged,
    ref,
    get,
    remove
} from "./firebase.js";

const form = document.getElementById("delete-book-form");
const error = document.getElementById("error");
const id = form.dataset.id;

function showError(text) {
    error.textContent = text;
    error.classList.remove("d-none");
}

onAuthStateChanged(auth, async function (user) {
    if (!user) {
        window.location.href = "/User/Login";
        return;
    }

    try {
        const snapshot = await get(ref(db, `books/${id}`));
        if (!snapshot.exists()) {
            showError("Listing not found.");
            return;
        }

        const book = snapshot.val();
        if (book.sellerId !== user.uid) {
            showError("You can only delete listings that you own.");
            return;
        }

        document.getElementById("book-title").textContent =
            `${book.title} (${book.edition || "No edition specified"})`;

        if (book.imageUrl) {
            const image = document.getElementById("book-image");
            image.src = book.imageUrl;
            image.alt = book.title;
            image.classList.remove("d-none");
        }

        form.addEventListener("submit", async function (event) {
            event.preventDefault();

            try {
                await remove(ref(db, `books/${id}`));
                sessionStorage.setItem("bookMessage", "Listing deleted successfully.");
                window.location.href = "/Seller/Listings";
            } catch (firebaseError) {
                showError(firebaseError.message);
            }
        });
    } catch (firebaseError) {
        showError(firebaseError.message);
    }
});