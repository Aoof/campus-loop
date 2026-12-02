import {
    db,
    ref,
    get,
    set
} from "./firebase.js";
import { requireUser, friendlyError } from "./session.js";

const form = document.getElementById("edit-book-form");
const error = document.getElementById("error");
const id = form.dataset.id;
const submitButton = form.querySelector("button[type=submit]");

function showError(text) {
    error.textContent = text;
    error.classList.remove("d-none");
}

// Attach the handler immediately so a native form submit (which would put
// every field in the URL) can never happen, even before auth resolves.
let book = null;
let user = null;
submitButton.disabled = true;

form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!book || !user) return;
    error.classList.add("d-none");

    const title = form.elements["Title"].value.trim();
    const description = form.elements["Description"].value.trim();
    const price = parseFloat(form.elements["Price"].value);
    const condition = form.elements["Condition"].value;
    const category = form.elements["Category"].value;

    if (!title || !description || Number.isNaN(price) || price < 0 || !condition || !category) {
        showError("Please complete all required listing fields.");
        return;
    }

    submitButton.disabled = true;
    try {
        await set(ref(db, `books/${id}`), {
            ...book,
            id: id,
            sellerId: user.uid,
            title: title,
            edition: form.elements["Edition"].value.trim(),
            author: form.elements["Author"].value.trim(),
            description: description,
            price: price,
            condition: condition,
            category: category,
            imageUrl: form.elements["ImageUrl"].value.trim(),
            isbn: form.elements["ISBN"].value.trim(),
            publisher: form.elements["Publisher"].value.trim(),
            publicationYear: form.elements["PublicationYear"].value.trim(),
            status: form.elements["Status"].value,
            updatedAt: new Date().toISOString()
        });

        sessionStorage.setItem("bookMessage", "Listing updated successfully.");
        window.location.href = "/Seller/Listings";
    } catch (firebaseError) {
        showError(friendlyError(firebaseError));
        submitButton.disabled = false;
    }
});

({ user } = await requireUser({ role: "Seller" }));

try {
    const snapshot = await get(ref(db, `books/${id}`));
    if (!snapshot.exists()) {
        showError("Listing not found.");
    } else if (snapshot.val().sellerId !== user.uid) {
        showError("You can only edit listings that you own.");
    } else {
        book = snapshot.val();
        form.elements["Title"].value = book.title || "";
        form.elements["Edition"].value = book.edition || "";
        form.elements["Author"].value = book.author || "";
        form.elements["ISBN"].value = book.isbn || "";
        form.elements["Description"].value = book.description || "";
        form.elements["Price"].value = book.price ?? 0;
        form.elements["Condition"].value = book.condition || "";
        form.elements["Category"].value = book.category || "";
        form.elements["Status"].value = book.status || "Available";
        form.elements["ImageUrl"].value = book.imageUrl || "";
        form.elements["Publisher"].value = book.publisher || "";
        form.elements["PublicationYear"].value = book.publicationYear || "";
        submitButton.disabled = false;
    }
} catch (firebaseError) {
    showError(friendlyError(firebaseError));
}
