// Where to go after signing in. Pure (no DOM, no Firebase) so it can be unit tested.

// Only same-site paths are allowed, so a crafted ?returnUrl= can never send someone to another site.
// Returns the cleaned path (with query and hash), or null when the value should be ignored.
export function safeReturnUrl(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > 2000) return null;
    // Control characters, backslashes and anything not starting with exactly one "/" can be
    // read by browsers as another host ("//evil", "/\evil", "/\t/evil").
    if (/[\u0000-\u001f\u007f\\]/.test(value)) return null;
    if (value[0] !== "/" || value[1] === "/") return null;

    let url;
    try {
        url = new URL(value, "http://campusloop.invalid");
    } catch (error) {
        return null;
    }
    if (url.origin !== "http://campusloop.invalid") return null;

    // Sending someone back to the sign-in or sign-up page would just loop.
    if (/^\/user(\/|$)/i.test(url.pathname)) return null;

    return url.pathname + url.search + url.hash;
}

// The login URL that brings the visitor back to `current` afterwards.
export function loginUrlFor(current) {
    const target = safeReturnUrl(current);
    return target ? `/User/Login?returnUrl=${encodeURIComponent(target)}` : "/User/Login";
}
