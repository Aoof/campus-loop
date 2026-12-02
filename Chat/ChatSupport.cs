using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;

namespace CampusLoop.Chat;

public static class ChatLimits
{
    public const int MaxEnvelopeChars = 64 * 1024;
    public const int MaxActiveDevicesPerUser = 5;
    public const int MaxKeyChars = 512;
    public const int SendsPerWindow = 10;
    public static readonly TimeSpan SendWindow = TimeSpan.FromSeconds(10);
    public static readonly TimeSpan TypingInterval = TimeSpan.FromSeconds(3);
}

public static class ClaimsExtensions
{
    /// <summary>The Firebase uid (the token's "sub" claim).</summary>
    public static string? Uid(this ClaimsPrincipal user) =>
        user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub");
}

public static partial class Ids
{
    [GeneratedRegex("^[A-Za-z0-9_-]{1,128}$")]
    private static partial Regex Safe();

    /// <summary>Firebase push ids and our device/client ids only contain these characters.</summary>
    public static bool IsSafe(string? value) => value is not null && Safe().IsMatch(value);
}

/// <summary>The only place that answers "may this uid touch this conversation?".</summary>
public class ChatAccess
{
    private readonly ChatDbContext _db;

    public ChatAccess(ChatDbContext db) => _db = db;

    /// <summary>Returns the conversation only if the uid is a participant; otherwise null (callers answer 404).</summary>
    public Task<Conversation?> GetForParticipantAsync(Guid conversationId, string uid, CancellationToken ct = default) =>
        _db.Conversations.FirstOrDefaultAsync(
            c => c.Id == conversationId && (c.SellerUid == uid || c.BuyerUid == uid), ct);

    public Task<bool> IsBlockedAsync(string a, string b, CancellationToken ct = default) =>
        _db.Blocks.AnyAsync(
            x => (x.BlockerUid == a && x.BlockedUid == b) || (x.BlockerUid == b && x.BlockedUid == a), ct);

    public Task<List<Device>> ActiveDevicesAsync(IEnumerable<string> uids, CancellationToken ct = default)
    {
        var list = uids.ToList();
        return _db.Devices.Where(d => list.Contains(d.Uid) && d.RevokedAt == null).ToListAsync(ct);
    }
}

public record BookInfo(string Id, string SellerId, string Title, string ImageUrl, decimal Price, string Status);

/// <summary>Reads listings and profiles from Firebase using the caller's own ID token, so it sees exactly what they may see.</summary>
public interface IFirebaseData
{
    Task<BookInfo?> GetBookAsync(string bookId, string callerToken, CancellationToken ct);
    Task<string?> GetRoleAsync(string uid, string callerToken, CancellationToken ct);
}

public class FirebaseData : IFirebaseData
{
    private readonly HttpClient _http;
    private readonly string _databaseUrl;

    public FirebaseData(HttpClient http, IConfiguration config)
    {
        _http = http;
        _databaseUrl = (config["Firebase:DatabaseUrl"] ?? "").TrimEnd('/');
    }

    private async Task<JsonElement?> GetAsync(string path, string token, CancellationToken ct)
    {
        var url = $"{_databaseUrl}/{path}.json?auth={Uri.EscapeDataString(token)}";
        using var response = await _http.GetAsync(url, ct);
        if (!response.IsSuccessStatusCode) return null;
        using var doc = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
        return doc.RootElement.ValueKind == JsonValueKind.Object ? doc.RootElement.Clone() : null;
    }

    public async Task<BookInfo?> GetBookAsync(string bookId, string callerToken, CancellationToken ct)
    {
        if (!Ids.IsSafe(bookId)) return null;
        var node = await GetAsync($"books/{bookId}", callerToken, ct);
        if (node is not { } b) return null;

        string Str(string name) => b.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() ?? "" : "";
        var price = b.TryGetProperty("price", out var pr) && pr.ValueKind == JsonValueKind.Number ? pr.GetDecimal() : 0m;
        return new BookInfo(bookId, Str("sellerId"), Str("title"), Str("imageUrl"), price, Str("status"));
    }

    public async Task<string?> GetRoleAsync(string uid, string callerToken, CancellationToken ct)
    {
        if (!Ids.IsSafe(uid)) return null;
        var node = await GetAsync($"users/{uid}", callerToken, ct);
        return node is { } n && n.TryGetProperty("role", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() : null;
    }
}

public record EnvelopeCheck(bool Ok, string? Error, string? ClientMessageId = null);

public static class EnvelopeValidator
{
    /// <summary>
    /// The server cannot read the message, but it checks the envelope is well formed, claims the real sender and
    /// conversation, and only wraps keys for active devices that belong to the two participants.
    /// </summary>
    public static EnvelopeCheck Validate(
        string envelope, Conversation conversation, string senderUid, string senderDeviceId,
        IReadOnlyCollection<Device> activeDevices)
    {
        if (string.IsNullOrEmpty(envelope) || envelope.Length > ChatLimits.MaxEnvelopeChars)
            return new(false, "Envelope is empty or too large.");

        JsonDocument doc;
        try { doc = JsonDocument.Parse(envelope); }
        catch (JsonException) { return new(false, "Envelope is not valid JSON."); }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("header", out var header) || header.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("keys", out var keys) || keys.ValueKind != JsonValueKind.Array
                || !root.TryGetProperty("ct", out _) || !root.TryGetProperty("sig", out _) || !root.TryGetProperty("epk", out _))
                return new(false, "Envelope is missing required fields.");

            string? H(string name) => header.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

            if (H("conversationId") != conversation.Id.ToString())
                return new(false, "Envelope is for a different conversation.");
            if (H("senderUid") != senderUid)
                return new(false, "Envelope sender does not match the signed-in user.");
            if (H("senderDeviceId") != senderDeviceId)
                return new(false, "Envelope device does not match.");
            var clientMessageId = H("clientMessageId");
            if (!Ids.IsSafe(clientMessageId))
                return new(false, "Envelope has an invalid message id.");

            if (!activeDevices.Any(d => d.Uid == senderUid && d.DeviceId == senderDeviceId))
                return new(false, "Sending device is not registered or was revoked.");

            if (keys.GetArrayLength() == 0 || keys.GetArrayLength() > ChatLimits.MaxActiveDevicesPerUser * 2)
                return new(false, "Envelope has no usable recipient keys.");

            var allowed = activeDevices
                .Where(d => conversation.HasParticipant(d.Uid))
                .Select(d => d.DeviceId)
                .ToHashSet();
            foreach (var key in keys.EnumerateArray())
            {
                if (key.ValueKind != JsonValueKind.Object
                    || !key.TryGetProperty("deviceId", out var id) || id.ValueKind != JsonValueKind.String
                    || !allowed.Contains(id.GetString()!))
                    return new(false, "Envelope wraps a key for an unknown device.");
            }

            return new(true, null, clientMessageId);
        }
    }
}

/// <summary>Small in-memory sliding-window limiter, keyed by uid.</summary>
public class SendRateLimiter
{
    private readonly Dictionary<string, Queue<DateTime>> _hits = new();
    private readonly Dictionary<string, DateTime> _typing = new();
    private readonly object _gate = new();
    private readonly Func<DateTime> _now;

    public SendRateLimiter() : this(() => DateTime.UtcNow) { }
    public SendRateLimiter(Func<DateTime> now) => _now = now;

    public bool TryAcquireSend(string uid)
    {
        lock (_gate)
        {
            var now = _now();
            if (!_hits.TryGetValue(uid, out var queue)) _hits[uid] = queue = new();
            while (queue.Count > 0 && now - queue.Peek() > ChatLimits.SendWindow) queue.Dequeue();
            if (queue.Count >= ChatLimits.SendsPerWindow) return false;
            queue.Enqueue(now);
            return true;
        }
    }

    public bool TryAcquireTyping(string uid, Guid conversationId)
    {
        lock (_gate)
        {
            var now = _now();
            var key = $"{uid}:{conversationId}";
            if (_typing.TryGetValue(key, out var last) && now - last < ChatLimits.TypingInterval) return false;
            _typing[key] = now;
            return true;
        }
    }
}
