import {
    db,
    onValue,
    ref,
    query,
    orderByChild,
    equalTo
} from "./firebase.js";
import { requireUser, formatPrice, friendlyError } from "./session.js";
import { listConversations } from "./chat/api.js";

const message = sessionStorage.getItem("bookMessage");
if (message) {
    document.getElementById("message").textContent = message;
    document.getElementById("message").classList.remove("d-none");
    sessionStorage.removeItem("bookMessage");
}

function showError(text) {
    const error = document.getElementById("error");
    error.textContent = text;
    error.classList.remove("d-none");
}

const { user, profile } = await requireUser({ role: "Seller" });

document.getElementById("seller-greeting").textContent =
    `Hello ${profile.fullName || (user.email ? user.email.split("@")[0] : "Seller")}!`;

const emptyState = document.getElementById("books-empty");

// "3 conversations" per listing. Optional: chat needs a verified email, so failures just hide it.
let conversationCounts = new Map();
let rerender = null;
if (user.emailVerified) {
    listConversations().then(function (conversations) {
        conversationCounts = new Map();
        for (const conversation of conversations) {
            conversationCounts.set(conversation.bookId, (conversationCounts.get(conversation.bookId) || 0) + 1);
        }
        if (rerender) rerender();
    }).catch(function () { });
}

function showConversations(link, bookId) {
    const count = conversationCounts.get(bookId) || 0;
    link.classList.toggle("d-none", count === 0);
    link.textContent = `${count} conversation${count === 1 ? "" : "s"}`;
    link.href = `/Messages?listing=${encodeURIComponent(bookId)}`;
}

onValue(query(ref(db, "books"), orderByChild("sellerId"), equalTo(user.uid)), function (snapshot) {
    const body = document.getElementById("books-body");
    const template = document.getElementById("book-row-template");
    body.replaceChildren();

    snapshot.forEach(function (child) {
        const book = child.val();
        if (!book) return;

        const row = template.content.cloneNode(true);
        const id = encodeURIComponent(child.key);
        const field = name => row.querySelector(`[data-field="${name}"]`);

        field("title").textContent = book.title;
        field("category").textContent = book.category;
        field("price").textContent = formatPrice(book.price);
        field("condition").textContent = book.condition;
        field("status").textContent = book.status;

        if (book.imageUrl) {
            field("image").src = book.imageUrl;
            field("image").alt = book.title;
            field("image").classList.remove("d-none");
        }

        field("edit").href = field("edit").dataset.url.replace("__ID__", id);
        field("delete").href = field("delete").dataset.url.replace("__ID__", id);
        field("messages").dataset.bookId = child.key;
        showConversations(field("messages"), child.key);
        body.appendChild(row);
    });

    emptyState.classList.toggle("d-none", body.children.length > 0);
    rerender = function () {
        body.querySelectorAll('[data-field="messages"]').forEach(link => showConversations(link, link.dataset.bookId));
    };
    rerender();
}, function (firebaseError) {
    showError(friendlyError(firebaseError));
});
