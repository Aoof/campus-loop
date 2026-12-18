
import { db, get, ref } from "./firebase.js";

import {
    requireUser,
    formatPrice,
    friendlyError
} from "./session.js";

const $ = id => document.getElementById(id);

const error = $("details-error");
const status = $("details-status");
const content = $("details-content");

function showError(message) {
    status.textContent = "";
    error.textContent = message;
    error.classList.remove("d-none");
}

function display(id, value) {
    $(id).textContent = value || "Not provided";
}

async function loadDetails() {
    try {
        // Make sure the visitor is signed in.
        const { user } = await requireUser();

        // The server validated the id and put it on the page.
        const bookId = document.querySelector("main[data-id]")?.dataset.id || "";

        if (!bookId) {
            showError("Listing not found.");
            return;
        }

        // Retrieve the listing from Firebase.
        const snapshot = await get(ref(db, `books/${bookId}`));

        if (!snapshot.exists()) {
            showError("This listing could not be found.");
            return;
        }

        const book = snapshot.val();

        // Only display available listings.
        if (book.status !== "Available") {
            showError("This listing is no longer available.");
            return;
        }

        // Display the book information.
        display(
            "details-title",
            book.title + (book.edition ? ` (${book.edition})` : "")
        );

        display("details-author", book.author);
        display("details-price", formatPrice(book.price));
        display("details-condition", book.condition);
        display("details-category", book.category);
        display("details-description", book.description);
        display("details-edition", book.edition);
        display("details-publisher", book.publisher);
        display("details-isbn", book.isbn);
        display("details-year", book.publicationYear);

        // Display the image if one exists.
        const image = $("details-image");
        const noImage = $("details-noimage");

        if (book.imageUrl) {
            image.src = book.imageUrl;
            image.alt = book.title || "Listing image";

            image.onload = function () {
                image.classList.remove("d-none");
                noImage.classList.add("d-none");
            };

            image.onerror = function () {
                image.classList.add("d-none");
                noImage.classList.remove("d-none");
            };
        } else {
            image.classList.add("d-none");
            noImage.classList.remove("d-none");
        }

        // Retrieve the seller's profile.
        try {
            // users/{uid} is owner-only; other users read publicProfiles.
            const snapshot = await get(ref(db, `publicProfiles/${book.sellerId}`));
            const seller = snapshot.exists() ? snapshot.val() : null;

            display(
                "details-seller",
                seller?.fullName || "CampusLoop seller"
            );
        } catch (profileError) {
            display("details-seller", "Seller information unavailable.");
        }

        // Do not allow users to message themselves.
        const messageButton = $("details-message");

        if (book.sellerId === user.uid) {
            messageButton.classList.add("d-none");
        } else {
            messageButton.href =
                `/Messages?book=${encodeURIComponent(bookId)}`;
        }

        status.textContent = "";
        content.classList.remove("d-none");

    } catch (firebaseError) {
        showError(friendlyError(firebaseError));
    }
}

loadDetails();
