# Buyer–seller chat: implementation plan

Goal: a buyer can message the seller about a specific listing; both talk in real time over WebSockets; messages are end-to-end encrypted so the CampusLoop server and database only ever hold ciphertext; every connection is tied to the existing Firebase Auth login.

Read together with `docs/app-audit-2026-12.md`. Phase 0 below is mostly audit fixes the chat cannot work without.

---

## 1. Architecture

```
 Browser (buyer)                          ASP.NET Core 9 (CampusLoop)                     Browser (seller)
 ─────────────────                        ───────────────────────────                     ─────────────────
 Firebase Auth ──ID token──┐              JwtBearer (issuer securetoken.google.com/…)
 WebCrypto keys in IndexedDB│              │
 encrypt(plaintext) ────────┼─ wss ──────► ChatHub  [Authorize]  ── Clients.Users(a,b) ──► decrypt(envelope)
                            └─ https ────► /api/chat/*  [Authorize]
                                           │  EF Core → SQLite (dev) / Postgres (prod)
                                           │  stores: devices' PUBLIC keys, conversations,
                                           │          ciphertext envelopes, read state
                                           └─ Firebase RTDB REST (caller's token) → books/{id}
```

Decisions:

| Choice | Picked | Why |
|---|---|---|
| Socket transport | **ASP.NET Core SignalR** (WebSockets, falls back to SSE/long-poll) | Already in the framework, no new server; JS client handles reconnect; `Clients.User(uid)` fans out to every tab/device of a user. |
| Auth on the socket | **Firebase ID token validated by `JwtBearer`** | No service-account secret needed: Firebase ID tokens are standard JWTs signed by Google (`Authority = https://securetoken.google.com/<projectId>`). The uid is the `sub` claim, which SignalR uses as the user id. |
| Message storage | **Server DB via EF Core** (SQLite dev, Postgres prod) | The .NET Firebase Admin SDK has no Realtime Database support, and keeping chat behind the server makes authorization ordinary C# instead of rules. Only ciphertext is stored. |
| Crypto | **WebCrypto only** (ECDH P-256, ECDSA P-256, HKDF-SHA-256, AES-256-GCM) | Built into every browser, no WASM blob, private keys can be non-extractable. |
| Listing / profile data | Stays in RTDB | Server reads `books/{id}` over REST with the **caller's** ID token (`?auth=<token>`), so it sees exactly what the caller may see. |

Alternative considered: chat entirely in RTDB (it already uses its own WebSocket) protected by rules. Less server code, but authorization moves into rules, rate limiting is impossible, and it is not the SignalR socket layer asked for. Not chosen.

---

## 2. Auth hook-up

Client (`wwwroot/js/session.js`, new, shared by every page):

```js
export async function requireUser({ role } = {})   // resolves {user, profile} or redirects to /User/Login
export async function idToken()                    // auth.currentUser.getIdToken()  (auto-refreshes)
export async function apiFetch(url, init)          // adds Authorization: Bearer <idToken>
```

SignalR client:

```js
new signalR.HubConnectionBuilder()
  .withUrl("/hubs/chat", { accessTokenFactory: () => idToken() })   // called on every (re)connect
  .withAutomaticReconnect([0, 2000, 5000, 10000, 30000])
  .build();
```

Server (`Program.cs`):

```csharp
var projectId = builder.Configuration["Firebase:ProjectId"]; // "campus-loop-b2772"
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
  .AddJwtBearer(o => {
      o.Authority = $"https://securetoken.google.com/{projectId}";
      o.TokenValidationParameters = new() {
          ValidIssuer = $"https://securetoken.google.com/{projectId}",
          ValidAudience = projectId,
          ValidateLifetime = true };
      o.Events = new() { OnMessageReceived = ctx => {          // WebSockets can't send headers
          var t = ctx.Request.Query["access_token"];
          if (!string.IsNullOrEmpty(t) && ctx.HttpContext.Request.Path.StartsWithSegments("/hubs/chat"))
              ctx.Token = t;
          return Task.CompletedTask; } };
  });
builder.Services.AddAuthorization(o => o.AddPolicy("Verified",
    p => p.RequireClaim("email_verified", "true")));          // audit M8
builder.Services.AddSignalR(o => { o.MaximumReceiveMessageSize = 64 * 1024; o.EnableDetailedErrors = false; });
...
app.UseAuthentication();
app.UseAuthorization();
app.MapHub<ChatHub>("/hubs/chat", o => o.CloseOnAuthenticationExpiration = true); // drops socket when the 1h token expires; client reconnects with a fresh one
```

- Make sure request logging never records the query string on `/hubs/chat` (it carries the token).
- The same JwtBearer scheme fixes audit H2: put `[Authorize]` + a rate limiter on `/Book/Search`.
- Role is not needed for chat authorization: who is the seller comes from `books/{id}.sellerId`, which rules make trustworthy (Phase 0).

---

## 3. End-to-end encryption design

### Keys

Each **browser profile** (a "device") creates, on first visit to Messages:

- `enc`: ECDH P-256 key pair — for receiving message keys.
- `sig`: ECDSA P-256 key pair — for signing what it sends.

Private keys are generated with `extractable: false` and stored as `CryptoKey` objects in IndexedDB (`campusloop-chat` DB, keyed by uid). JavaScript on the page can *use* them but cannot export them. Public keys (raw/SPKI, base64) and a random `deviceId` are registered with `POST /api/chat/devices`.

### Sending a message

```
K        = random AES-256-GCM key (per message)
header   = { v:1, conversationId, clientMessageId(uuid), senderUid, senderDeviceId, sentAt }
ct       = AES-GCM(K, iv, plaintextJson, aad = canonical(header))
eph      = fresh ECDH P-256 key pair (per message)
for each recipient device d   (other party's active devices + sender's own other devices):
    kek_d = HKDF-SHA256( ECDH(eph.priv, d.encPub), salt = clientMessageId, info = "campusloop/v1/kek|" + d.deviceId )
    wk_d  = AES-GCM(kek_d, iv_d, K)
sig      = ECDSA-SHA256(sender.sig.priv, canonical(header, iv, ct, eph.pub, [d, iv_d, wk_d]...))
envelope = { header, iv, ct, epk: eph.pub, keys:[{deviceId, iv, wk}], sig }
```

Receiving device: find its `keys` entry → derive `kek` with its `enc` private key and `epk` → unwrap `K` → verify `sig` against the sender device's pinned `sig` public key → decrypt `ct` with the header as AAD. Any failure shows the bubble as "This message couldn't be verified", never as text.

Plaintext JSON: `{ kind: "text", text: "…" }` (max 4 000 chars). `kind` leaves room for "offer" / "meetup" cards later.

### Trust in keys

The server hands out public keys, so a malicious server could hand out its own. Mitigations, all in v1:

1. **Pinning (TOFU)**: the first keys seen for a contact are stored in IndexedDB. If a contact's device set changes, the thread shows a system line: "Sam signed in on a new device." If a pinned key *changes* for the same deviceId, sending is blocked until the user acknowledges.
2. **Safety number**: the lock pill in the thread header opens a dialog with a 30-digit code = SHA-256 over both users' sorted uids and device public keys, shown as 6 groups of 5 digits. Copy: "Compare this with Sam when you meet to swap the book. If it matches, nobody is reading your chat." Marking it verified shows a check on the pill until keys change.

### What is and isn't protected

| Protected | Not protected (be honest in the Privacy page) |
|---|---|
| Message text, from the server, DB backups, hosting provider, and anyone with DB access | Metadata: who talks to whom, about which listing, when, message sizes, read times, typing events |
| Tampering/forgery of messages (AES-GCM + signature) | **The JavaScript itself.** Web E2EE trusts the server to deliver honest code. A compromised server or an XSS bug can read messages. CSP + SRI (audit L6) are therefore part of this feature, not polish. |
| Messages already sent if the *sender's* device is later compromised (per-message ephemeral key) | Past messages if a *recipient's* long-term `enc` key is stolen (no ratchet in v1 → see Phase 5) |

### Devices, logout, history

- A new browser can't read messages sent before it registered. The UI says so ("Earlier messages are on your other device") instead of showing broken bubbles.
- Log out asks "Remove chat keys from this browser?" (default **yes**; campus lab computers are shared). Yes → delete IndexedDB keys and `DELETE /api/chat/devices/{id}`.
- Optional encrypted key backup with a recovery PIN is Phase 5.

### Reporting with E2EE

The server can't read chats, so "Report" sends the selected envelopes **plus their message keys `K`** from the reporter's device. The server decrypts only those messages, and the sender's signature proves they wrote them. Moderators see exactly what was reported, nothing else.

---

## 4. Server design

Folder `Chat/`:

| File | Contents |
|---|---|
| `ChatDbContext.cs` | EF Core context + migrations |
| `Entities.cs` | `Device(Uid, DeviceId, EncPub, SigPub, CreatedAt, RevokedAt)` · `Conversation(Id, BookId, SellerUid, BuyerUid, BookTitle, BookImageUrl, BookPrice, CreatedAt, LastMessageAt)` unique `(BookId, BuyerUid)` · `Message(Seq bigint identity, ConversationId, SenderUid, SenderDeviceId, ClientMessageId, Envelope varbinary ≤64 KB, CreatedAt)` unique `(SenderUid, ClientMessageId)` · `ReadState(ConversationId, Uid, LastReadSeq)` · `Block(BlockerUid, BlockedUid)` · `Report(...)` |
| `ChatController.cs` | REST, all `[Authorize(Policy="Verified")]`, see below |
| `ChatHub.cs` | SignalR hub, `[Authorize(Policy="Verified")]` |
| `ChatAccess.cs` | One place for "is uid a participant of conversation X / blocked?" used by both |
| `FirebaseBooks.cs` | Typed `HttpClient`: `GET {databaseURL}/books/{id}.json?auth={callerToken}` |

REST:

| Method | Route | Rules |
|---|---|---|
| POST | `/api/chat/devices` | Register/refresh caller's device. Max 5 active devices per uid. |
| DELETE | `/api/chat/devices/{deviceId}` | Caller's own device only. |
| GET | `/api/chat/conversations/{id}/devices` | Active public keys of both participants. Participant only. |
| POST | `/api/chat/conversations` `{bookId}` | Reads the book with the caller's token. 404 if missing; 409 if `status != Available` or caller is the seller. Get-or-create on `(bookId, buyerUid)`; snapshots title/image/price so the thread survives listing deletion (audit M9). |
| GET | `/api/chat/conversations` | Caller's conversations, newest first, with last envelope + unread count. |
| GET | `/api/chat/conversations/{id}/messages?beforeSeq=&limit=50` | Participant only. |
| POST | `/api/chat/blocks`, `/api/chat/reports` | |

Hub methods (server → client events in brackets):

| Method | Does |
|---|---|
| `SendMessage(conversationId, clientMessageId, envelope)` → `{seq, createdAt}` | Participant check; not blocked; `senderDeviceId` belongs to caller and isn't revoked; every `keys[].deviceId` is an active device of a participant; size ≤ 64 KB; rate limit 10 msgs / 10 s per uid. Insert is idempotent on `(SenderUid, ClientMessageId)` so a retry after reconnect can't duplicate. Then `Clients.Users(seller, buyer)` ← `[MessageReceived]`. |
| `Typing(conversationId)` | Throttled to 1 per 3 s; → other user `[Typing]`. Not stored. |
| `MarkRead(conversationId, seq)` | Monotonic update; → other user `[ReadUpTo]`. |

Using `Clients.Users(...)` instead of groups means there is no "join room" step to get wrong.

Rules for the server code: never log envelopes or the query string; return 404 (not 403) for conversations the caller isn't in.

---

## 5. Client design

New files under `wwwroot/js/chat/`:

| File | Responsibility |
|---|---|
| `keystore.js` | IndexedDB: own keys, deviceId, pinned contact keys, verified flags |
| `crypto.js` | Pure functions: `encryptMessage`, `decryptMessage`, `safetyNumber`. No DOM, no network → unit-testable in Node (`node --test`, Node ≥ 20 has WebCrypto) |
| `api.js` | REST via `apiFetch` |
| `connection.js` | SignalR connection, reconnect state, outbox (pending sends retried with the same `clientMessageId`) |
| `chat-ui.js` | Rendering, composer, scroll, a11y |

SignalR JS client vendored to `wwwroot/lib/microsoft-signalr/` (libman, pinned), like Bootstrap and jQuery already are.

---

## 6. UI / UX

One **Messages** page for both roles at `/Messages` (replaces `Seller/Inbox`), linked from both dashboards and from the nav with an unread badge.

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ Messages                                         [Search conversations…]             │
├──────────────────────────────┬───────────────────────────────────────────────────────┤
│ ● Sam K.              2m     │ ┌─[cover]  Calculus: Early Transcendentals, 8th ed.─┐ │
│   [cvr] Calculus 8th · $45   │ │          $45 · Like New · Available  [View listing]│ │
│   Can we meet at the libr…   │ └───────────────────────────────────────────────────┘ │
│                              │  Sam K.                          🔒 End-to-end encrypted│
│   Priya M.          Tue      │ ───────────────────── Today ─────────────────────────│
│   [cvr] Organic Chem · $30   │  ╭───────────────────────╮                            │
│   You: Sold, sorry!          │  │ Is this still available?│                          │
│                              │  ╰───────────────────────╯ 10:02                      │
│                              │                       ╭────────────────────────────╮  │
│                              │                       │ Yes! Library at 3pm works?  │  │
│                              │                       ╰────────────────────────────╯  │
│                              │                                         10:05 · Read  │
│                              │  Sam is typing…                                       │
│                              │ [Is it still available?] [Meet on campus?] [Offer…]   │
│                              │ ┌──────────────────────────────────────────┐ [Send ➤] │
│                              │ │ Write a message…                          │          │
│                              │ └──────────────────────────────────────────┘          │
└──────────────────────────────┴───────────────────────────────────────────────────────┘
```

Behaviour:

- **Entry points**: "Message seller" on the listing card/detail (buyer) → `POST /api/chat/conversations` → opens the thread with the composer focused and quick-reply chips. Sellers reach threads from Messages and from a per-listing "N conversations" link in My Listings.
- **List**: other person's name + initials avatar, listing thumbnail/title/price, decrypted last-message preview ("You: …" for own), relative time, bold + dot when unread. Search filters by name/listing title client-side (decrypted text never leaves the browser).
- **Thread**: listing context card pinned on top with live status; if Sold/Unavailable, a muted banner "This listing is marked sold" (chat stays open). Bubbles grouped by sender within 5 min, day separators, own messages right in primary colour, others left in light grey. States under own last message: *Sending…* → *Sent* → *Read*; failed sends show "Not sent · Retry".
- **Composer**: auto-growing textarea (max 6 lines), Enter sends, Shift+Enter new line, 4 000-char limit with a counter after 3 500, disabled with explanation while keys are being set up or the contact is blocked.
- **Realtime**: typing indicator, live read receipts, a thin top banner "Reconnecting…" / "You're offline — messages will send when you're back", "↓ New messages" pill when scrolled up, older messages loaded on scroll-up with a skeleton.
- **Encryption UX**: first visit shows a one-time inline note "Your messages are end-to-end encrypted. Only you and the other student can read them." Lock pill → safety-number dialog. New-device and key-change notices as centred system lines.
- **Safety**: kebab menu → Block, Report (select messages), "Delete conversation for me".
- **Empty states**: no conversations (buyer: "Find a book and tap Message seller" + Browse button; seller: "When a buyer messages you about a listing it shows up here").
- **Mobile (<768 px)**: list and thread are separate screens; thread has a back arrow; composer sticks above the keyboard (`100dvh`, `env(safe-area-inset-bottom)`).
- **Accessibility**: messages region `role="log" aria-live="polite"`; each bubble has an accessible label "Sam, 10:02: …"; focus returns to composer after send; all actions keyboard reachable; colour contrast ≥ 4.5:1; respects `prefers-reduced-motion`.
- Styling stays with the existing Bootstrap 5 look (rounded-4 cards, primary blue) in a new `wwwroot/css/chat.css`.

---

## 7. Phases

**Phase 0 — prerequisites (audit fixes)**

1. `database.rules.json` + `firebase.json`, deployed. Draft:

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "users": {
      "$uid": {
        ".read": "auth != null && auth.uid === $uid",
        ".write": "auth != null && auth.uid === $uid && (!data.exists() || newData.child('role').val() === data.child('role').val())",
        ".validate": "newData.hasChildren(['id','fullName','email','role']) && newData.child('id').val() === $uid && (newData.child('role').val() === 'Buyer' || newData.child('role').val() === 'Seller') && newData.child('fullName').isString() && newData.child('fullName').val().length <= 80"
      }
    },
    "publicProfiles": {
      "$uid": {
        ".read": "auth != null",
        ".write": "auth != null && auth.uid === $uid",
        ".validate": "newData.child('fullName').isString() && newData.child('fullName').val().length <= 80"
      }
    },
    "books": {
      ".read": "auth != null",
      ".indexOn": ["sellerId", "status"],
      "$bookId": {
        ".write": "auth != null && ((!data.exists() && newData.child('sellerId').val() === auth.uid && root.child('users').child(auth.uid).child('role').val() === 'Seller') || (data.exists() && data.child('sellerId').val() === auth.uid && (!newData.exists() || newData.child('sellerId').val() === auth.uid)))",
        ".validate": "newData.hasChildren(['sellerId','title','description','price','condition','category','status']) && newData.child('title').isString() && newData.child('title').val().length <= 200 && newData.child('description').val().length <= 5000 && newData.child('price').isNumber() && newData.child('price').val() >= 0 && newData.child('price').val() <= 10000 && newData.child('status').val().matches(/^(Available|Sold|Unavailable)$/) && (!newData.child('imageUrl').exists() || newData.child('imageUrl').val() === '' || newData.child('imageUrl').val().beginsWith('https://'))"
      }
    }
  }
}
```

   (`users` is now private, so names other people see come from `publicProfiles/{uid}`, written at registration.)
2. `session.js` with `requireUser({role})`, used by every page; role guards on seller pages; Buyer dashboard auth + logout; auth-aware nav.
3. Buyer **Browse** (`/Buyer/Books`) and listing detail with "Message seller".
4. Seller listings query by `sellerId` (audit H3); form-handler fixes (H4).
5. Email verification on register (M8) — the chat policy requires it.

**Phase 1 — server**: JwtBearer, EF Core + SQLite, entities/migration, `ChatController`, `ChatHub`, `ChatAccess`, `FirebaseBooks`, rate limiter, `[Authorize]` on `/Book/Search`. xUnit + `WebApplicationFactory` tests with a test JWT signer: non-participant → 404, unverified email → 403, oversized envelope rejected, duplicate `clientMessageId` stored once, revoked device can't send, rate limit triggers.

**Phase 2 — client crypto**: `keystore.js`, `crypto.js`, device registration. `node --test` suite: round-trip; every byte-flip in header/ct/keys/sig fails; wrong device can't unwrap; signature from another device rejected; safety number is symmetric (A↔B same) and changes when any key changes.

**Phase 3 — UI**: Messages page, chat.css, connection/outbox, quick replies, mobile layout, nav badge, entry points from listings.

**Phase 4 — hardening & E2EE audit** (gate before calling it done):

- [ ] CSP without `unsafe-inline` for scripts (move the inline `style=` attributes too, or allow `style-src 'unsafe-inline'` only), SRI on CDN scripts, `connect-src 'self' wss: https://*.firebaseio.com https://*.googleapis.com`.
- [ ] DB dump contains no plaintext (insert a canary string, grep the SQLite file and logs).
- [ ] Server logs never include envelopes or `access_token`.
- [ ] Two-browser manual test: send, receive, typing, read receipts, offline → reconnect → outbox flushes, token expiry (force with a 1-min test token) → reconnect.
- [ ] Key change and new device notices appear; safety numbers match on both sides.
- [ ] Logout with "remove keys" leaves no `campusloop-chat` IndexedDB.
- [ ] Rules unit tests in the Firebase emulator: stranger can't read `users/*`, can't write another seller's book, Buyer can't create a book, role can't change.
- [ ] Privacy page updated with the protected / not-protected table above.

**Phase 5 — later**: forward secrecy via a Double Ratchet (adopt `vodozemac` WASM/Olm rather than hand-rolling); encrypted key backup with a recovery PIN; encrypted photo attachments in Firebase Storage; push notifications with no message content; "make an offer" / "propose meetup" message kinds.

---

## 8. Files touched (summary)

New: `database.rules.json`, `firebase.json`, `Chat/*.cs`, `Controllers/MessagesController.cs`, `Views/Messages/Index.cshtml`, `wwwroot/js/session.js`, `wwwroot/js/chat/*.js`, `wwwroot/css/chat.css`, `wwwroot/lib/microsoft-signalr/`, `Views/Buyer/Books.cshtml`, `wwwroot/js/book-browse.js`, `tests/CampusLoop.Tests/`, `tests/js/crypto.test.mjs`.

Changed: `Program.cs`, `CampusLoop.csproj` (JwtBearer, EF Core SQLite packages), `appsettings.json` (`Firebase:ProjectId`, `Firebase:DatabaseUrl`, connection string), `Views/Shared/_Layout.cshtml` (nav, CSP-friendly), `Views/Buyer/Index.cshtml`, `Views/Seller/Index.cshtml` (Inbox → Messages), `Register.js` (publicProfiles, email verification), all seller page scripts (session.js), `Controllers/BookController.cs` (`[Authorize]`, rate limit). Removed: `Views/Seller/Inbox.cshtml`.
