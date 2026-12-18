// Realtime Database rules tests for CampusLoop, run against the local emulator only.
// Each journey repeats the exact paths, shapes and queries used in wwwroot/js/*.js.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { ref, set, get, push, remove, update, query, orderByChild, equalTo, serverTimestamp } from "firebase/database";

let env;
before(async () => {
    env = await initializeTestEnvironment({
        projectId: "demo-campusloop",
        database: {
            host: "127.0.0.1",
            port: 9123,
            rules: readFileSync(new URL("../../database.rules.json", import.meta.url), "utf8")
        }
    });
});
after(async () => { await env.cleanup(); });

const BUYER = "buyerUid", SELLER = "sellerUid", SELLER2 = "seller2Uid", NEWU = "newUid", LEGACY = "legacyUid";
const now = "2026-12-18T00:00:00.000Z";
const user = (uid, role, extra = {}) => ({ id: uid, fullName: `Name ${uid}`, email: `${uid}@x.test`, role, createdAt: now, ...extra });
// Listings created before listedAt existed have no such field; new ones carry a server timestamp.
const oldBook = (sellerId, extra = {}) => ({
    id: "b1", sellerId, title: "Calculus", edition: "8th", author: "Stewart", description: "Good book",
    price: 25, condition: "Good", category: "Textbook", imageUrl: "", isbn: "9781285741550",
    publisher: "Cengage", publicationYear: "2015", status: "Available", createdAt: now, updatedAt: now, ...extra
});
const newBook = (sellerId, extra = {}) => oldBook(sellerId, { listedAt: serverTimestamp(), ...extra });

beforeEach(async () => {
    await env.clearDatabase();
    await env.withSecurityRulesDisabled(async (ctx) => {
        await set(ref(ctx.database()), {
            users: {
                [BUYER]: user(BUYER, "Buyer"),
                [SELLER]: user(SELLER, "Seller"),
                [SELLER2]: user(SELLER2, "Seller"),
                [LEGACY]: user(LEGACY, "Buyer") // predates publicProfiles
            },
            publicProfiles: {
                [BUYER]: { fullName: `Name ${BUYER}`, role: "Buyer" },
                [SELLER]: { fullName: `Name ${SELLER}`, role: "Seller" },
                [SELLER2]: { fullName: `Name ${SELLER2}`, role: "Seller" }
            },
            books: {
                b1: oldBook(SELLER),                                            // old listing, no listedAt
                b2: oldBook(SELLER, { id: "b2", status: "Sold", listedAt: 1700000000000 }),
                b3: oldBook(SELLER2, { id: "b3", listedAt: 1700000000000 })
            }
        });
    });
});

const as = (uid) => uid
    ? env.authenticatedContext(uid, { email: `${uid}@x.test`, email_verified: true }).database()
    : env.unauthenticatedContext().database();

async function outcome(fn) {
    try { await fn(); return "ALLOW"; }
    catch (e) {
        if (/permission[_ ]denied/i.test(e.message || "") || e.code === "PERMISSION_DENIED") return "DENY";
        throw e;
    }
}
const scenario = (group, name, expected, fn) =>
    test(`${group} :: ${name}`, async () => assert.equal(await outcome(fn), expected));

// ---------- Register.js: one multi-path write ----------
const registerWrite = (db, uid, role, overrides = {}, publicOverrides = {}) => update(ref(db), {
    [`users/${uid}`]: user(uid, role, overrides),
    [`publicProfiles/${uid}`]: { fullName: overrides.fullName ?? `Name ${uid}`, role, ...publicOverrides }
});
for (const role of ["Buyer", "Seller"]) {
    scenario("Register", `as ${role}`, "ALLOW", () => registerWrite(as(NEWU), NEWU, role));
}
scenario("Register", "email typed with capitals still matches the token", "ALLOW", () =>
    registerWrite(as(NEWU), NEWU, "Buyer", { email: "NewUid@X.TEST" }));
scenario("Register", "role Admin", "DENY", () => registerWrite(as(NEWU), NEWU, "Admin"));
scenario("Register", "id is another uid", "DENY", () => registerWrite(as(NEWU), NEWU, "Buyer", { id: BUYER }));
scenario("Register", "email that is not the signed-in email", "DENY", () =>
    registerWrite(as(NEWU), NEWU, "Buyer", { email: "dean@college.edu" }));
scenario("Register", "extra field isAdmin", "DENY", () => registerWrite(as(NEWU), NEWU, "Buyer", { isAdmin: true }));
scenario("Register", "fullName of 80 characters", "ALLOW", () => registerWrite(as(NEWU), NEWU, "Buyer", { fullName: "a".repeat(80) }));
scenario("Register", "fullName of 81 characters", "DENY", () => registerWrite(as(NEWU), NEWU, "Buyer", { fullName: "a".repeat(81) }));
scenario("Register", "fullName not a string", "DENY", () => registerWrite(as(NEWU), NEWU, "Buyer", { fullName: 5 }));
scenario("Register", "createdAt of 1 MB", "DENY", () => registerWrite(as(NEWU), NEWU, "Buyer", { createdAt: "x".repeat(1_000_000) }));
scenario("Register", "public profile with a bad role fails the whole write", "DENY", async () => {
    const db = as(NEWU);
    await registerWrite(db, NEWU, "Buyer", {}, { role: "Admin" });
});
scenario("Register", "...and leaves no users node behind", "ALLOW", async () => {
    const db = as(NEWU);
    await outcome(() => registerWrite(db, NEWU, "Buyer", {}, { role: "Admin" }));
    await env.withSecurityRulesDisabled(async (ctx) => {
        assert.equal((await get(ref(ctx.database(), `users/${NEWU}`))).exists(), false);
    });
});
scenario("Register", "someone else's uid", "DENY", () => registerWrite(as(NEWU), BUYER, "Seller"));
scenario("Register", "signed out", "DENY", () => registerWrite(as(null), NEWU, "Buyer"));
scenario("Register", "extra field in publicProfiles", "DENY", () =>
    set(ref(as(NEWU), `publicProfiles/${NEWU}`), { fullName: "x", role: "Buyer", admin: true }));

// ---------- Login / nav / privacy ----------
scenario("Login", "read own users/{uid}", "ALLOW", () => get(ref(as(BUYER), `users/${BUYER}`)));
scenario("Login", "re-sync publicProfiles (same role)", "ALLOW", () =>
    set(ref(as(SELLER), `publicProfiles/${SELLER}`), { fullName: `Name ${SELLER}`, role: "Seller" }));
scenario("Login", "legacy account creates publicProfiles", "ALLOW", () =>
    set(ref(as(LEGACY), `publicProfiles/${LEGACY}`), { fullName: `Name ${LEGACY}`, role: "Buyer" }));
scenario("Privacy", "read another user's users/{uid}", "DENY", () => get(ref(as(BUYER), `users/${SELLER}`)));
scenario("Privacy", "list users", "DENY", () => get(ref(as(BUYER), "users")));
scenario("Privacy", "read publicProfiles/{other}", "ALLOW", () => get(ref(as(BUYER), `publicProfiles/${SELLER}`)));
scenario("Privacy", "list publicProfiles", "DENY", () => get(ref(as(BUYER), "publicProfiles")));

// ---------- become-seller.js: one multi-path write ----------
const upgrade = (uid, fullName) => update(ref(as(uid)), {
    [`users/${uid}/role`]: "Seller",
    [`publicProfiles/${uid}`]: { fullName, role: "Seller" }
});
scenario("BecomeSeller", "Buyer upgrades", "ALLOW", () => upgrade(BUYER, `Name ${BUYER}`));
scenario("BecomeSeller", "legacy Buyer without a public profile upgrades in one write", "ALLOW", () =>
    upgrade(LEGACY, `Name ${LEGACY}`));
scenario("BecomeSeller", "...and the role changed", "ALLOW", async () => {
    await upgrade(LEGACY, `Name ${LEGACY}`);
    assert.equal((await get(ref(as(LEGACY), `users/${LEGACY}/role`))).val(), "Seller");
});
scenario("BecomeSeller", "a failing public profile stops the role change too", "ALLOW", async () => {
    await outcome(() => update(ref(as(LEGACY)), {
        [`users/${LEGACY}/role`]: "Seller",
        [`publicProfiles/${LEGACY}`]: { fullName: "x".repeat(81), role: "Seller" }
    }));
    assert.equal((await get(ref(as(LEGACY), `users/${LEGACY}/role`))).val(), "Buyer");
});
scenario("RoleTamper", "Seller to Buyer (users)", "DENY", () => set(ref(as(SELLER), `users/${SELLER}/role`), "Buyer"));
scenario("RoleTamper", "Seller to Buyer (publicProfiles)", "DENY", () => set(ref(as(SELLER), `publicProfiles/${SELLER}/role`), "Buyer"));
scenario("RoleTamper", "Buyer to Admin", "DENY", () => set(ref(as(BUYER), `users/${BUYER}/role`), "Admin"));
scenario("RoleTamper", "delete own users node", "DENY", () => remove(ref(as(BUYER), `users/${BUYER}`)));
scenario("RoleTamper", "change own id", "DENY", () => set(ref(as(BUYER), `users/${BUYER}/id`), SELLER));
scenario("RoleTamper", "upgrade someone else", "DENY", () => set(ref(as(BUYER), `users/${SELLER2}/role`), "Seller"));
scenario("RoleTamper", "change own email to another address", "DENY", () =>
    set(ref(as(BUYER), `users/${BUYER}/email`), "dean@college.edu"));

// ---------- book-create.js ----------
async function createAs(uid, overrides = {}, build = newBook) {
    const db = as(uid);
    const newRef = push(ref(db, "books"));
    await set(newRef, { ...build(uid), id: newRef.key, ...overrides });
}
scenario("Create", "Seller, exact create shape", "ALLOW", () => createAs(SELLER));
scenario("Create", "Seller with https cover", "ALLOW", () => createAs(SELLER, { imageUrl: "https://books.google.com/x?id=1&img=1" }));
scenario("Create", "price 0", "ALLOW", () => createAs(SELLER, { price: 0 }));
scenario("Create", "price 10000", "ALLOW", () => createAs(SELLER, { price: 10000 }));
scenario("Create", "upgraded Buyer", "ALLOW", async () => {
    await set(ref(as(BUYER), `users/${BUYER}/role`), "Seller");
    await createAs(BUYER);
});
scenario("Create", "price over 10000", "DENY", () => createAs(SELLER, { price: 10000.01 }));
scenario("Create", "negative price", "DENY", () => createAs(SELLER, { price: -1 }));
scenario("Create", "price as a string", "DENY", () => createAs(SELLER, { price: "25" }));
scenario("Create", "missing title", "DENY", async () => {
    const b = newBook(SELLER); delete b.title;
    await set(push(ref(as(SELLER), "books")), b);
});
scenario("Create", "empty title", "DENY", () => createAs(SELLER, { title: "" }));
scenario("Create", "title of 201 characters", "DENY", () => createAs(SELLER, { title: "t".repeat(201) }));
scenario("Create", "description of 5000 characters", "ALLOW", () => createAs(SELLER, { description: "d".repeat(5000) }));
scenario("Create", "description of 5001 characters", "DENY", () => createAs(SELLER, { description: "d".repeat(5001) }));
scenario("Create", "bad status", "DENY", () => createAs(SELLER, { status: "Deleted" }));
scenario("Create", "http image link", "DENY", () => createAs(SELLER, { imageUrl: "http://example.com/a.jpg" }));
scenario("Create", "javascript image link", "DENY", () => createAs(SELLER, { imageUrl: "javascript:alert(1)" }));
scenario("Create", "spoofed sellerId", "DENY", () => createAs(SELLER, { sellerId: SELLER2 }));
scenario("Create", "Buyer", "DENY", () => createAs(BUYER));
scenario("Create", "signed out", "DENY", async () => { await set(push(ref(as(null), "books")), newBook("x")); });
scenario("Create", "overwrite another seller's key", "DENY", () => set(ref(as(SELLER), "books/b3"), newBook(SELLER, { id: "b3" })));
scenario("Create", "unknown field", "DENY", () => createAs(SELLER, { featured: true }));
scenario("Create", "nested unknown field", "DENY", () => createAs(SELLER, { x: { y: 1 } }));
scenario("Create", "1 MB author", "DENY", () => createAs(SELLER, { author: "a".repeat(1_000_000) }));
scenario("Create", "each text field at its limit", "ALLOW", () => createAs(SELLER, {
    edition: "e".repeat(50), author: "a".repeat(200), isbn: "i".repeat(20), publisher: "p".repeat(200), publicationYear: "2015"
}));
for (const [field, over] of [["edition", 51], ["author", 201], ["isbn", 21], ["publisher", 201], ["publicationYear", 5], ["condition", 41], ["category", 41]]) {
    scenario("Create", `${field} of ${over} characters`, "DENY", () => createAs(SELLER, { [field]: "z".repeat(over) }));
}
scenario("Create", "condition as an object", "DENY", () => createAs(SELLER, { condition: { a: 1 } }));
scenario("Create", "createdAt of 1 MB", "DENY", () => createAs(SELLER, { createdAt: "x".repeat(1_000_000) }));
scenario("Create", "listedAt set to a far future number", "DENY", () => createAs(SELLER, { listedAt: 253402300799000 }));
scenario("Create", "listedAt missing", "DENY", () => createAs(SELLER, {}, oldBook));
scenario("Create", "listedAt as a string", "DENY", () => createAs(SELLER, { listedAt: "now" }));

// ---------- book-edit.js: explicit whitelist, createdAt and listedAt carried over ----------
async function editAs(uid, id, overrides = {}) {
    const db = as(uid);
    const book = (await get(ref(db, `books/${id}`))).val();
    const next = {
        id, sellerId: uid, title: "Edited", edition: book.edition, author: book.author, description: book.description,
        price: book.price, condition: book.condition, category: book.category, imageUrl: book.imageUrl, isbn: book.isbn,
        publisher: book.publisher, publicationYear: book.publicationYear, status: "Available",
        updatedAt: now, ...overrides
    };
    if (typeof book.createdAt === "string" && !("createdAt" in overrides)) next.createdAt = book.createdAt;
    if (typeof book.listedAt === "number" && !("listedAt" in overrides)) next.listedAt = book.listedAt;
    await set(ref(db, `books/${id}`), next);
}
scenario("Edit", "own old listing (no listedAt)", "ALLOW", () => editAs(SELLER, "b1"));
scenario("Edit", "own listing with listedAt", "ALLOW", () => editAs(SELLER, "b2"));
scenario("Edit", "mark Sold", "ALLOW", () => editAs(SELLER, "b1", { status: "Sold" }));
scenario("Edit", "mark Unavailable", "ALLOW", () => editAs(SELLER, "b1", { status: "Unavailable" }));
scenario("Edit", "re-list a Sold listing", "ALLOW", () => editAs(SELLER, "b2"));
scenario("Edit", "price only", "ALLOW", () => set(ref(as(SELLER), "books/b1/price"), 30));
scenario("Edit", "an old listing that carries extra fields can be rewritten with the whitelist", "ALLOW", async () => {
    await env.withSecurityRulesDisabled(ctx => set(ref(ctx.database(), "books/b1/featured"), true));
    await editAs(SELLER, "b1");
});
scenario("Edit", "keeping createdAt is required", "DENY", () => editAs(SELLER, "b1", { createdAt: "2030-01-01T00:00:00.000Z" }));
scenario("Edit", "changing listedAt", "DENY", () => editAs(SELLER, "b2", { listedAt: 1800000000000 }));
scenario("Edit", "adding listedAt to an old listing", "DENY", () => editAs(SELLER, "b1", { listedAt: 1800000000000 }));
scenario("Edit", "moving the listing to another seller", "DENY", () => set(ref(as(SELLER), "books/b1/sellerId"), SELLER2));
scenario("Edit", "another seller's listing", "DENY", () => editAs(SELLER, "b3"));
scenario("Edit", "Buyer edits a listing", "DENY", () => editAs(BUYER, "b1"));
scenario("Edit", "Buyer marks a listing Sold", "DENY", () => update(ref(as(BUYER), "books/b1"), { status: "Sold" }));
scenario("Edit", "negative price", "DENY", () => set(ref(as(SELLER), "books/b1/price"), -5));
scenario("Edit", "removing description", "DENY", () => remove(ref(as(SELLER), "books/b1/description")));
scenario("Edit", "signed out", "DENY", () => set(ref(as(null), "books/b1/price"), 1));

// ---------- book-delete.js ----------
scenario("Delete", "own listing", "ALLOW", () => remove(ref(as(SELLER), "books/b1")));
scenario("Delete", "another seller's listing", "DENY", () => remove(ref(as(SELLER), "books/b3")));
scenario("Delete", "Buyer deletes a listing", "DENY", () => remove(ref(as(BUYER), "books/b1")));
scenario("Delete", "the whole books node", "DENY", () => remove(ref(as(SELLER), "books")));

// ---------- reads ----------
scenario("Browse", "status==Available query", "ALLOW", async () => {
    const snap = await get(query(ref(as(BUYER), "books"), orderByChild("status"), equalTo("Available")));
    const ids = []; snap.forEach(c => { ids.push(c.key); });
    assert.deepEqual(ids.sort(), ["b1", "b3"]);
});
scenario("MyListings", "sellerId==uid query", "ALLOW", async () => {
    const snap = await get(query(ref(as(SELLER), "books"), orderByChild("sellerId"), equalTo(SELLER)));
    const ids = []; snap.forEach(c => { ids.push(c.key); });
    assert.deepEqual(ids.sort(), ["b1", "b2"]);
});
scenario("Details", "read books/{id}", "ALLOW", () => get(ref(as(BUYER), "books/b1")));
scenario("Details", "seller name comes from publicProfiles, not users", "ALLOW", () => get(ref(as(BUYER), `publicProfiles/${SELLER}`)));
scenario("Chat", "server reads books/{id} and users/{own uid} with the caller's token", "ALLOW", async () => {
    await get(ref(as(BUYER), "books/b3"));
    await get(ref(as(BUYER), `users/${BUYER}`));
});
for (const path of ["books", "books/b1", `users/${BUYER}`, `publicProfiles/${SELLER}`, "publicProfiles", "users", "/"]) {
    scenario("SignedOut", `read ${path}`, "DENY", () => get(ref(as(null), path)));
}
scenario("SignedOut", "browse query", "DENY", () => get(query(ref(as(null), "books"), orderByChild("status"), equalTo("Available"))));
