import {
    auth,
    db,
    onAuthStateChanged,
    ref,
    get,
    set
} from "./firebase.js";

const form = document.getElementById("edit-book-form");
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
            showError("You can only edit listings that you own.");
            return;
        }

        form.elements["Title"].value = book.title || "";
        form.elements["Edition"].value = book.edition || "";
        form.elements["Author"].value = book.author || "";
        form.elements["ISBN"].value = book.isbn || "";
        form.elements["Description"].value = book.description || "";
        form.elements["Price"].value = book.price || 0;
        form.elements["Condition"].value = book.condition || "";
        form.elements["Category"].value = book.category || "";
        form.elements["Status"].value = book.status || "Available";
        form.elements["ImageUrl"].value = book.imageUrl || "";
        form.elements["Publisher"].value = book.publisher || "";
        form.elements["PublicationYear"].value = book.publicationYear || "";

        form.addEventListener("submit", async function (event) {
            event.preventDefault();

            const title = form.elements["Title"].value.trim();
            const description = form.elements["Description"].value.trim();
            const price = parseFloat(form.elements["Price"].value);
            const condition = form.elements["Condition"].value;
            const category = form.elements["Category"].value;

            if (!title || !description || Number.isNaN(price) || !condition || !category) {
                showError("Please complete all required listing fields.");
                return;
            }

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
                showError(firebaseError.message);
            }
        });
    } catch (firebaseError) {
        showError(firebaseError.message);
    }
});