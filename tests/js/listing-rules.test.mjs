import { test } from "node:test";
import assert from "node:assert/strict";
import { LISTING_LIMITS, clip, validateListing, listedTime } from "../../wwwroot/js/listing-rules.js";

const ok = (extra = {}) => ({
    title: "Calculus", description: "Good book", price: 25, condition: "Good", category: "Textbook",
    edition: "8th", author: "Stewart", imageUrl: "", isbn: "9781285741550", publisher: "Cengage",
    publicationYear: "2015", ...extra
});

test("a normal listing passes", () => assert.equal(validateListing(ok()), null));

test("required fields", () => {
    for (const key of ["title", "description", "condition", "category"]) {
        assert.match(validateListing(ok({ [key]: "" })), /complete all required/);
    }
    assert.match(validateListing(ok({ price: NaN })), /complete all required/);
});

test("price must be 0 to 10000", () => {
    assert.equal(validateListing(ok({ price: 0 })), null);
    assert.equal(validateListing(ok({ price: 10000 })), null);
    assert.match(validateListing(ok({ price: 10000.01 })), /between 0 and/);
    assert.match(validateListing(ok({ price: 15000 })), /between 0 and/);
    assert.match(validateListing(ok({ price: -1 })), /between 0 and/);
});

test("length limits match the database rules", () => {
    for (const [key, max] of Object.entries(LISTING_LIMITS)) {
        if (key === "maxPrice") continue;
        const value = key === "imageUrl" ? "https://x.test/" + "a".repeat(max) : "a".repeat(max);
        const exact = key === "imageUrl" ? "https://" + "a".repeat(max - 8) : "a".repeat(max);
        assert.equal(validateListing(ok({ [key]: exact })), null, `${key} at limit`);
        assert.match(validateListing(ok({ [key]: value + "a" })), /characters or fewer/, `${key} over limit`);
    }
});

test("image links must be https", () => {
    assert.equal(validateListing(ok({ imageUrl: "https://i.imgur.com/a.jpg" })), null);
    assert.match(validateListing(ok({ imageUrl: "http://i.imgur.com/a.jpg" })), /https/);
    assert.match(validateListing(ok({ imageUrl: "javascript:alert(1)" })), /https/);
});

test("clip shortens only when needed", () => {
    assert.equal(clip("abc", 5), "abc");
    assert.equal(clip("abcdef", 5), "abcde");
    assert.equal(clip(null, 5), "");
});

test("listedTime prefers the server timestamp, falls back to createdAt, then 0", () => {
    assert.equal(listedTime({ listedAt: 1700000000000, createdAt: "2020-01-01T00:00:00Z" }), 1700000000000);
    assert.equal(listedTime({ createdAt: "2020-01-01T00:00:00.000Z" }), Date.parse("2020-01-01T00:00:00.000Z"));
    assert.equal(listedTime({}), 0);
    assert.equal(listedTime({ createdAt: "garbage" }), 0);
});
