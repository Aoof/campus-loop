import { db, ref, get, query, orderByChild, equalTo } from "./firebase.js";
import { currentUser, readProfile, revealGatedContent, formatPrice } from "./session.js";
import { listedTime } from "./listing-rules.js";

const $ = id => document.getElementById(id);

function fill(id, value) {
    $(id).textContent = String(value);
}

function addAction(list, href, title, text) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.className = "ledger-row";
    link.href = href;
    const strong = document.createElement("strong");
    strong.textContent = title;
    const span = document.createElement("span");
    span.textContent = text;
    link.append(strong, span);
    item.append(link);
    list.append(item);
}

function renderLatest(books, uid) {
    const list = $("home-latest");
    const template = $("home-latest-template");
    const status = $("home-latest-status");
    list.replaceChildren();

    if (!books.length) {
        status.textContent = "No listings are available yet. Check back soon.";
        list.classList.add("d-none");
        return;
    }
    status.classList.add("d-none");
    list.classList.remove("d-none");

    books.slice(0, 5).forEach(function (book) {
        const row = template.content.cloneNode(true);
        const field = name => row.querySelector(`[data-field="${name}"]`);
        field("title").textContent = book.title;
        field("meta").textContent = [book.author, book.condition].filter(Boolean).join(" · ");
        field("price").textContent = formatPrice(book.price);
        field("link").href = book.sellerId === uid
            ? `/Book/Edit/${encodeURIComponent(book.id)}`
            : `/Messages?book=${encodeURIComponent(book.id)}`;
        list.append(row);
    });
}

async function loadUnread(user) {
    if (!user.emailVerified) {
        fill("stat-unread", "–");
        return;
    }
    try {
        const chat = await import("./chat/api.js");
        const conversations = await chat.listConversations();
        fill("stat-unread", conversations.filter(c => c.unread > 0).length);
    } catch (error) {
        fill("stat-unread", "–");
    }
}

async function loadListings(user, isSeller) {
    try {
        const snapshot = await get(query(ref(db, "books"), orderByChild("status"), equalTo("Available")));
        const books = [];
        snapshot.forEach(function (child) {
            const book = child.val();
            if (book) books.push({ ...book, id: child.key });
        });
        books.sort((a, b) => listedTime(b) - listedTime(a));

        fill("stat-available", books.length);
        if (isSeller) fill("stat-mine", books.filter(b => b.sellerId === user.uid).length);
        renderLatest(books, user.uid);
    } catch (error) {
        $("home-latest-status").textContent = "Listings couldn't be loaded right now.";
    }
}

async function main() {
    const user = await currentUser();
    if (!user) {
        revealGatedContent();
        return;
    }

    let profile = null;
    try {
        profile = await readProfile(user.uid);
    } catch (error) { /* show the page without the name */ }

    const isSeller = !!profile && profile.role === "Seller";
    const name = (profile && profile.fullName) || (user.email ? user.email.split("@")[0] : "there");
    fill("home-name", name);

    $("stat-mine-wrap").classList.toggle("d-none", !isSeller);
    const actions = $("home-actions");
    addAction(actions, "/Buyer/Books", "Browse listings", "Everything currently available.");
    addAction(actions, "/Messages", "Messages", "Your conversations.");
    if (isSeller) {
        addAction(actions, "/Book/Create", "Add a listing", "Look a book up by ISBN and set a price.");
        addAction(actions, "/Seller/Listings", "My listings", "Edit, mark sold or remove.");
    } else {
        addAction(actions, "/Seller/Join", "Start selling", "List your own books.");
    }

    $("home-guest").classList.add("d-none");
    $("home-member").classList.remove("d-none");
    revealGatedContent();

    await Promise.all([loadListings(user, isSeller), loadUnread(user)]);
}

await main();
