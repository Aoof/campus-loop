import {
    db,
    onValue,
    ref,
    query,
    orderByChild,
    equalTo
} from "./firebase.js";
import { requireUser, formatPrice, friendlyError } from "./session.js";

const grid = document.getElementById("browse-grid");
const template = document.getElementById("browse-card-template");
const status = document.getElementById("browse-status");
const search = document.getElementById("browse-search");
const category = document.getElementById("browse-category");
const error = document.getElementById("browse-error");

let books = [];
let me = null;

function render() {
    const term = search.value.trim().toLowerCase();
    const selected = category.value;

    const matches = books.filter(function (book) {
        if (selected && book.category !== selected) return false;
        if (!term) return true;
        return [book.title, book.author, book.isbn].some(function (value) {
            return (value || "").toLowerCase().includes(term);
        });
    });

    grid.replaceChildren();
    matches.forEach(function (book) {
        const card = template.content.cloneNode(true);
        const field = name => card.querySelector(`[data-field="${name}"]`);

        field("title").textContent = book.title + (book.edition ? ` (${book.edition})` : "");
        field("author").textContent = book.author || "";
        field("price").textContent = formatPrice(book.price);
        field("condition").textContent = book.condition;
        field("category").textContent = book.category;
        field("description").textContent = (book.description || "").slice(0, 140);
        if (book.sellerId === me) {
            field("message").textContent = "Your listing";
            field("message").href = `/Book/Edit/${encodeURIComponent(book.id)}`;
            field("message").setAttribute("aria-label", `Edit your listing ${book.title}`);
        } else {
            field("message").href = `/Messages?book=${encodeURIComponent(book.id)}`;
            field("message").setAttribute("aria-label", `Message the seller about ${book.title}`);
        }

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
            ? "No listings match your search."
            : "No listings are available yet. Check back soon.";
}

search.addEventListener("input", render);
category.addEventListener("change", render);

({ user: { uid: me } } = await requireUser());

onValue(query(ref(db, "books"), orderByChild("status"), equalTo("Available")), function (snapshot) {
    books = [];
    snapshot.forEach(function (child) {
        const book = child.val();
        if (book) books.push({ ...book, id: child.key });
    });
    books.sort(function (a, b) {
        return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
    error.classList.add("d-none");
    render();
}, function (firebaseError) {
    status.textContent = "";
    error.textContent = friendlyError(firebaseError);
    error.classList.remove("d-none");
});
