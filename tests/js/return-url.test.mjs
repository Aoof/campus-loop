import { test } from "node:test";
import assert from "node:assert/strict";
import { safeReturnUrl, loginUrlFor } from "../../wwwroot/js/return-url.js";

test("keeps same-site paths, query and hash", () => {
    assert.equal(safeReturnUrl("/Messages?c=abc"), "/Messages?c=abc");
    assert.equal(safeReturnUrl("/Buyer/Details/-Nx_1"), "/Buyer/Details/-Nx_1");
    assert.equal(safeReturnUrl("/Buyer/Books?x=1#top"), "/Buyer/Books?x=1#top");
});

test("rejects anything that could leave the site", () => {
    for (const bad of [
        "https://evil.example", "http://evil.example/x", "//evil.example", "///evil.example",
        "/\\evil.example", "\\\\evil.example", "/\t/evil.example", "/\n/evil.example",
        "javascript:alert(1)", "evil.example", "", "   ", "data:text/html,x"
    ]) {
        assert.equal(safeReturnUrl(bad), null, JSON.stringify(bad));
    }
});

test("rejects non-strings and absurd lengths", () => {
    assert.equal(safeReturnUrl(null), null);
    assert.equal(safeReturnUrl(undefined), null);
    assert.equal(safeReturnUrl(42), null);
    assert.equal(safeReturnUrl({}), null);
    assert.equal(safeReturnUrl("/" + "a".repeat(2001)), null);
});

test("never loops back to the sign-in or sign-up pages", () => {
    assert.equal(safeReturnUrl("/User/Login"), null);
    assert.equal(safeReturnUrl("/user/register?x=1"), null);
    assert.equal(safeReturnUrl("/User"), null);
    assert.equal(safeReturnUrl("/Users-guide"), "/Users-guide");
});

test("loginUrlFor carries the page, encoded, or nothing", () => {
    assert.equal(loginUrlFor("/Messages?c=a b&d=1"), "/User/Login?returnUrl=%2FMessages%3Fc%3Da%2520b%26d%3D1");
    assert.equal(loginUrlFor("/User/Login"), "/User/Login");
    assert.equal(loginUrlFor("//evil.example"), "/User/Login");
});

test("round trip: what loginUrlFor writes, safeReturnUrl reads back", () => {
    const target = "/Buyer/Details/-Nx_1?from=home&x=a%2Fb";
    const url = new URL(loginUrlFor(target), "http://localhost");
    assert.equal(safeReturnUrl(url.searchParams.get("returnUrl")), target);
});
