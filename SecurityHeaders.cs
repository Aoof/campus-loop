using System.Security.Cryptography;

namespace CampusLoop;

/// <summary>
/// Response headers that keep script execution limited to this site and the Firebase SDK it loads.
/// Chat is end-to-end encrypted in the browser, so any injected script could read messages: the CSP is
/// part of the feature, not polish. No 'unsafe-inline' for scripts or styles; the one inline script
/// (the SRI import map) carries a per-response nonce.
/// </summary>
public static class SecurityHeaders
{
    public const string NonceKey = "csp-nonce";

    /// <summary>
    /// Firebase SDK 10.12.2, pinned to the bytes we reviewed (subresource integrity). Browsers without import map
    /// integrity support ignore it. Changing the SDK version in wwwroot/js/firebase.js means recomputing these.
    /// </summary>
    private static readonly Dictionary<string, string> FirebaseIntegrity = new()
    {
        ["https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"] = "sha384-stTNz2qNbq7DNZ/YGSW5tO9xP6QJJfI4FWVs8ua/u1eqMw9QYxdFg859xCkme49a",
        ["https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"] = "sha384-xc1TV9O0/6B1UfdVv335cLLPR5z0/W7C/tHMVb0Io3DzsB2qscQnsXnZgVh/+kdU",
        ["https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js"] = "sha384-GMUqaxAPpkj8jQCL8e83m1SEpQulR00by0/cr0h0nsQr/xNnDmKaK1HY/gfYKQfT"
    };

    /// <summary>
    /// The import map tag. It is built here and written with Html.Raw because ASP.NET Core 9 replaces any literal
    /// &lt;script type="importmap"&gt; in a view with its own generated map, which would drop this one.
    /// </summary>
    public static string ImportMapTag(string? nonce) =>
        $"<script type=\"importmap\" nonce=\"{nonce}\">{System.Text.Json.JsonSerializer.Serialize(new { integrity = FirebaseIntegrity })}</script>";

    public static string Build(string nonce) => string.Join("; ",
        "default-src 'self'",
        $"script-src 'self' 'nonce-{nonce}' https://www.gstatic.com https://*.firebaseio.com",
        "style-src 'self'",
        "img-src 'self' https: data:",
        "font-src 'self'",
        // 'self' covers our own wss:// SignalR socket; the rest is the Firebase Auth and Realtime Database traffic.
        "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebasedatabase.app wss://*.firebasedatabase.app",
        "frame-src https://*.firebaseapp.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'");

    public static IApplicationBuilder UseSecurityHeaders(this IApplicationBuilder app) => app.Use(async (context, next) =>
    {
        var nonce = Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));
        context.Items[NonceKey] = nonce;
        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            headers["Content-Security-Policy"] = Build(nonce);
            headers["X-Content-Type-Options"] = "nosniff";
            headers["Cross-Origin-Opener-Policy"] = "same-origin";
            headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
            headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()";
            return Task.CompletedTask;
        });
        await next();
    });
}
