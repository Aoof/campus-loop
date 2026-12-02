# CampusLoop audit — 2026-12-02

Scope: every tracked source file at `cf4aaee` (ASP.NET Core 9 MVC shell, Firebase Auth + Realtime Database used directly from the browser). `dotnet build` passes with 0 warnings. There are no tests.

Severity: **Critical** = exploitable now / data exposure · **High** = broken feature or easy abuse · **Medium** = real bug, limited blast radius · **Low** = polish.

## How the app is actually secured today

All authorization lives in browser JavaScript. The ASP.NET server has no authentication (`app.UseAuthorization()` runs with no scheme and no `[Authorize]` anywhere), every page is served to anyone, and the only thing standing between a visitor and the data is the Firebase Realtime Database security rules. Those rules are not in the repository, and the live database answers unauthenticated reads:

```
GET https://campus-loop-b2772-default-rtdb.firebaseio.com/.json?shallow=true
→ {"books":true,"users":true}
GET .../users.json?shallow=true
→ {"0ZZu…JY2":true,"RaPw…Yv1":true}
```

(Probed read-only with `shallow=true`; no writes were attempted.) This is the default "test mode" posture, so writes are very likely open too. Fixing the rules is the first thing to do, and the chat feature depends on it (see the chat plan, Phase 0).

## Findings

### Critical

| # | Where | Problem | Fix |
|---|---|---|---|
| C1 | Firebase RTDB rules (not in repo) | Whole database is readable without signing in: every user's full name, email and role, and every listing. Almost certainly writable too. | Add `database.rules.json` (draft in the chat plan, Phase 0), deploy with `firebase deploy --only database`, keep it in git. |
| C2 | `wwwroot/js/book-edit.js:33`, `book-delete.js:33` | "You can only edit/delete listings you own" is a client-side `if`. Anyone can run `set(ref(db,'books/<id>'), …)` or `remove(...)` from devtools on any listing, including changing its `sellerId` to themselves. | Enforce ownership in rules: write allowed only when `data.sellerId == auth.uid` and `newData.sellerId == auth.uid`. |
| C3 | `wwwroot/js/Register.js:58`, `Login.js:96` | Role is written by the client into `users/{uid}/role` and is never enforced. A Buyer can rewrite their own role, and (more simply) nothing checks role at all: a Buyer can open `/Seller/Index`, `/Book/Create` and create listings. | Rules: `role` must be `Buyer`/`Seller` and immutable after creation; only Sellers may create `books/*`. Client: guard seller pages on role. Later, move role to a Firebase custom claim set server-side. |

### High

| # | Where | Problem | Fix |
|---|---|---|---|
| H1 | `Views/Buyer/Index.cshtml:11` | "Browse listings" links to `/Buyer/Books`, which does not exist → 404. Buyers have no way to see any listing, so the buyer half of the marketplace does not work. | Add `BuyerController.Books` + `book-browse.js` (search/filter, listing cards, listing detail with "Message seller"). Needed for chat anyway. |
| H2 | `Controllers/BookController.cs:27` | `/Book/Search` is an anonymous proxy that spends the server's Google Books API key. Anyone can script it to burn the quota. | Require an authenticated Firebase ID token (same JwtBearer setup as chat), add `AddRateLimiter` (e.g. 20/min per user). |
| H3 | `book-list.js:46` | Seller's listing page subscribes to the entire `books` node and filters by `sellerId` in the browser: every seller downloads every listing on every change. Once rules require ownership for reads this breaks; today it is a scaling and data-exposure problem. | `query(ref(db,'books'), orderByChild('sellerId'), equalTo(user.uid))` + `".indexOn": ["sellerId","status"]` in rules. |
| H4 | `book-create.js:136`, `book-edit.js:51`, `book-delete.js:48` | Submit handlers are attached only after `onAuthStateChanged` resolves. Before that, pressing the button does a native GET submit (no `method`/`action`), reloading the page with every field in the URL query string. Handlers are also attached inside the auth callback, so any later auth-state change (sign-out/in in another tab) stacks a second handler → duplicate writes. The submit button is never disabled, so double-clicks create duplicate listings. | Attach one submit handler at module load that `preventDefault()`s and reads a `currentUser` variable; disable the button while saving. |
| H5 | `Register.js:55-64` | Account creation and profile write are not atomic. If the `set` fails (rules, network) the Auth account exists with no profile; every later login fails with "Your user profile was not found" and the email can't be re-registered. | On profile-write failure, `deleteUser(user)` and show the error; or let Login create a missing profile after asking for the role. |
| H6 | Buyer flow overall | Buyer dashboard has no auth check, no logout, no data. | Mirror the seller dashboard: auth guard, role guard, logout, links to Browse and Messages. |

### Medium

| # | Where | Problem | Fix |
|---|---|---|---|
| M1 | All seller pages | No role check: a signed-in Buyer gets the full seller UI (see C3). | Shared `requireRole("Seller")` helper in a `session.js` module. |
| M2 | `Views/Shared/_Layout.cshtml:22-29` | Nav ignores auth state: no Dashboard/Messages/Log out, still shows template "Privacy" link; logged-in users visiting `/User/Login` see the login form. | Auth-aware nav driven by `session.js`; redirect signed-in users away from Login/Register. |
| M3 | `Login.js:104`, `Register.js:72`, edit/create/delete | Raw Firebase messages shown to users ("Firebase: Error (auth/invalid-credential).") | Map common codes (`auth/invalid-credential`, `auth/email-already-in-use`, `auth/too-many-requests`, `PERMISSION_DENIED`) to plain sentences. |
| M4 | `book-create.js:152`, `book-edit.js:82` | `createdAt`/`updatedAt` come from the client clock and can be forged. | Use `serverTimestamp()`; validate in rules. |
| M5 | `book-create.js:79` | On a non-JSON error (404 HTML, proxy error) `response.json()` throws and the user sees a JSON parse error. | Check `content-type` before parsing; fall back to a generic message. |
| M6 | `Views/Seller/Edit.cshtml:25-26` | Condition/Category selects have no placeholder option; a listing with an unexpected value silently shows "New"/"Textbook" and is saved back that way. | Add the empty option as on Create, and validate allowed values in rules. |
| M7 | Listings data | No server-side validation of anything: price can be negative or a string, title can be 1 MB, `imageUrl` can be any URL (tracking pixels, mixed content). | `.validate` rules on types/lengths; restrict `imageUrl` to `https://`; later, upload photos to Firebase Storage instead of free URLs. |
| M8 | Product fit | A *campus* marketplace with open sign-up and no email verification: anyone with any email can register and message students. | Require `email_verified` (send verification on register) and optionally restrict to the school's email domain in rules and on the server. |
| M9 | `book-delete.js:52` | Hard delete. Once chat exists, deleting a listing orphans its conversations. | Soft delete (`status: "Removed"`) or keep a denormalised listing snapshot in each conversation (the chat plan does the latter). |

### Low

| # | Where | Problem | Fix |
|---|---|---|---|
| L1 | `firebase.js:33` | `window.firebaseAuth` exposes auth helpers globally for no reason. | Remove. |
| L2 | `book-list.js:61` | Price printed raw (`$12.5`). | `Intl.NumberFormat(undefined,{style:"currency",currency:"CAD"})`. |
| L3 | `Views/Seller/Listings.cshtml` | No empty state when the seller has no listings; no loading state. | Add both. |
| L4 | `Views/Seller/Index.cshtml:15-16` | Two `<h1>`s for one heading. | One `<h1>` with a line break. |
| L5 | `Views/Home/Privacy.cshtml` | Template placeholder text. Needs real content once messages are stored. | Write a short privacy page (what is stored, E2EE note). |
| L6 | `Program.cs` | No security headers / CSP. Firebase and gstatic scripts are loaded from a CDN with no SRI. | Add CSP (`script-src 'self' https://www.gstatic.com`, `connect-src` for Firebase + `wss:`), `X-Content-Type-Options`, `Referrer-Policy`. |
| L7 | `Views/Seller/Inbox.cshtml` | Placeholder page. | Replaced by the chat feature. |
| L8 | Repo | No tests, no `database.rules.json`, no `firebase.json`. | Add rules + emulator-based rules tests (`@firebase/rules-unit-testing`) and an xUnit project for the server. |

### Things that are fine

- All user content is rendered with `textContent` / Razor encoding; no XSS sink found.
- Google Books description HTML is stripped through `DOMParser` + `textContent`.
- ISBN normalisation and validation are consistent client and server side; Google Books errors and timeouts are handled.
- Password reset does not reveal whether an email exists.
- The Firebase web `apiKey` in `firebase.js` is a public identifier, not a secret; protection comes from rules (C1) and, optionally, App Check.

## Suggested order

1. C1–C3 + H3 (rules file, indexed seller query) — one change, deploy rules.
2. H4, H5, M3 (form handling and error messages).
3. H1, H6, M1, M2 (buyer browse, role guards, shared session module) — prerequisite for chat.
4. H2 (auth + rate limit on `/Book/Search`) — lands with the chat server auth work.
5. Remaining Medium/Low.
