
import {
    db,
    onValue,
    ref,
    query,
    orderByChild,
    equalTo
} from "./firebase.js";

import {
    requireUser,
    formatPrice,
    friendlyError
} from "./session.js";
import { listedTime } from "./listing-rules.js";

const grid = document.getElementById("browse-grid");
const template = document.getElementById("browse-card-template");
const status = document.getElementById("browse-status");

const search = document.getElementById("browse-search");
const category = document.getElementById("browse-category");
const condition = document.getElementById("browse-condition");

const error = document.getElementById("browse-error");

let books = [];
let me = null;

// Populate the condition filter using the available listings.
function populateConditions() {
    const selectedCondition = condition.value;

    const conditions = [...new Set(
        books
            .map(book => book.condition)
            .filter(value => value)
    )].sort();

    condition.replaceChildren();

    const defaultOption = document.createElement("option");
    defaultOption.value = "";
    defaultOption.textContent = "All conditions";

    condition.appendChild(defaultOption);

    conditions.forEach(value => {
        const option = document.createElement("option");

        option.value = value;
        option.textContent = value;

        condition.appendChild(option);
    });

    // Keep the previous selection if it still exists.
    if (conditions.includes(selectedCondition)) {
        condition.value = selectedCondition;
    }
}

// Filter and display listings.
function render() {
    const term = search.value.trim().toLowerCase();
    const selectedCategory = category.value;
    const selectedCondition = condition.value;

    const matches = books.filter(function (book) {

        // Category filter.
        if (selectedCategory &&
            book.category !== selectedCategory) {
            return false;
        }

        // Condition filter.
        if (selectedCondition &&
            book.condition !== selectedCondition) {
            return false;
        }

        // Search filter.
        if (!term) return true;

        return [
            book.title,
            book.author,
            book.isbn
        ].some(function (value) {
            return String(value || "")
                .toLowerCase()
                .includes(term);
        });
    });

    grid.replaceChildren();

    matches.forEach(function (book) {
        const card = template.content.cloneNode(true);

        const field = name =>
            card.querySelector(`[data-field="${name}"]`);

        field("title").textContent =
            book.title + (book.edition ? ` (${book.edition})` : "");

        field("author").textContent = book.author || "";

        field("price").textContent = formatPrice(book.price);

        field("condition").textContent = book.condition || "";

        field("category").textContent = book.category || "";

        field("description").textContent =
            (book.description || "").slice(0, 140);
        field("details").href =
            `/Buyer/Details/${encodeURIComponent(book.id)}`;

        // Do not send users to seller editing functionality.
        if (book.sellerId === me) {
            field("message").textContent = "Your listing";
            field("message").removeAttribute("href");
            field("message").classList.add("disabled");
            field("message").setAttribute("aria-disabled", "true");
        } else {
            field("message").href =
                `/Messages?book=${encodeURIComponent(book.id)}`;

            field("message").setAttribute(
                "aria-label",
                `Message the seller about ${book.title}`
            );
        }

        // Display the listing image when available.
        if (book.imageUrl) {
            field("image").src = book.imageUrl;
            field("image").alt = book.title;

            field("image").classList.remove("d-none");
            field("noimage").classList.add("d-none");
        }

        grid.appendChild(card);
    });

    status.textContent = matches.length
        ? `${matches.length} listing${matches.length === 1 ? "" : "s"} available.`
        : books.length
            ? "No listings match your search or filters."
            : "No listings are available yet. Check back soon.";
}

// Listen for user input.
search.addEventListener("input", render);
category.addEventListener("change", render);
condition.addEventListener("change", render);

// Get the authenticated user.
({ user: { uid: me } } = await requireUser());

// Load available listings from Firebase.
onValue(
    query(
        ref(db, "books"),
        orderByChild("status"),
        equalTo("Available")
    ),
    function (snapshot) {

        books = [];

        snapshot.forEach(function (child) {
            const book = child.val();

            if (book) {
                books.push({
                    ...book,
                    id: child.key
                });
            }
        });

        // Sort newest listings first.
        books.sort(function (a, b) {
            return listedTime(b) - listedTime(a);
        });

        populateConditions();

        error.classList.add("d-none");

        render();
    },
    function (firebaseError) {
        status.textContent = "";

        error.textContent = friendlyError(firebaseError);
        error.classList.remove("d-none");
    }
);
