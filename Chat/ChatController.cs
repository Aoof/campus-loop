using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace CampusLoop.Chat;

public record RegisterDeviceRequest(string DeviceId, string EncPub, string SigPub);
public record CreateConversationRequest(string BookId);
public record BlockRequest(string Uid);
public record ReportRequest(Guid ConversationId, string Reason, string Evidence);

[ApiController]
[Route("api/chat")]
[Authorize(Policy = "Verified")]
public class ChatController : ControllerBase
{
    private readonly ChatDbContext _db;
    private readonly ChatAccess _access;
    private readonly IFirebaseData _firebase;

    public ChatController(ChatDbContext db, ChatAccess access, IFirebaseData firebase)
    {
        _db = db;
        _access = access;
        _firebase = firebase;
    }

    private string Uid => User.Uid() ?? throw new InvalidOperationException("Authenticated request without a uid.");

    private static bool IsKey(string? value) =>
        !string.IsNullOrEmpty(value) && value.Length <= ChatLimits.MaxKeyChars
        && Convert.TryFromBase64String(value.PadRight(value.Length + (4 - value.Length % 4) % 4, '='), new byte[ChatLimits.MaxKeyChars], out _);

    // ---- devices ---------------------------------------------------------------------------

    [HttpPost("devices")]
    public async Task<IActionResult> RegisterDevice([FromBody] RegisterDeviceRequest request, CancellationToken ct)
    {
        if (!Ids.IsSafe(request.DeviceId) || !IsKey(request.EncPub) || !IsKey(request.SigPub))
            return BadRequest(new { message = "Invalid device registration." });

        var uid = Uid;
        var device = await _db.Devices.FirstOrDefaultAsync(d => d.DeviceId == request.DeviceId, ct);
        if (device is not null)
        {
            // Device ids and their keys are immutable and belong to one user.
            if (device.Uid != uid || device.EncPub != request.EncPub || device.SigPub != request.SigPub)
                return Conflict(new { message = "Device id is already registered." });
            if (device.RevokedAt is not null)
                return Conflict(new { message = "This device was removed. Generate new keys." });
            return Ok(new { deviceId = device.DeviceId });
        }

        var active = await _db.Devices.CountAsync(d => d.Uid == uid && d.RevokedAt == null, ct);
        if (active >= ChatLimits.MaxActiveDevicesPerUser)
            return StatusCode(StatusCodes.Status409Conflict,
                new { message = "You have too many signed-in browsers. Remove one first." });

        _db.Devices.Add(new Device
        {
            Uid = uid,
            DeviceId = request.DeviceId,
            EncPub = request.EncPub,
            SigPub = request.SigPub,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync(ct);
        return Ok(new { deviceId = request.DeviceId });
    }

    [HttpDelete("devices/{deviceId}")]
    public async Task<IActionResult> RemoveDevice(string deviceId, CancellationToken ct)
    {
        var device = await _db.Devices.FirstOrDefaultAsync(d => d.DeviceId == deviceId && d.Uid == Uid, ct);
        if (device is null) return NotFound();
        device.RevokedAt ??= DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("conversations/{id:guid}/devices")]
    public async Task<IActionResult> ConversationDevices(Guid id, CancellationToken ct)
    {
        var conversation = await _access.GetForParticipantAsync(id, Uid, ct);
        if (conversation is null) return NotFound();

        var devices = await _access.ActiveDevicesAsync(new[] { conversation.SellerUid, conversation.BuyerUid }, ct);
        return Ok(devices.Select(d => new { uid = d.Uid, deviceId = d.DeviceId, encPub = d.EncPub, sigPub = d.SigPub }));
    }

    // ---- conversations ---------------------------------------------------------------------

    [HttpPost("conversations")]
    public async Task<IActionResult> CreateConversation([FromBody] CreateConversationRequest request, CancellationToken ct)
    {
        var uid = Uid;
        var token = await HttpContext.GetTokenAsync("access_token");
        if (string.IsNullOrEmpty(token) || !Ids.IsSafe(request.BookId)) return BadRequest(new { message = "Invalid request." });

        var book = await _firebase.GetBookAsync(request.BookId, token, ct);
        if (book is null || string.IsNullOrEmpty(book.SellerId)) return NotFound(new { message = "Listing not found." });
        if (book.SellerId == uid) return Conflict(new { message = "You can't message yourself about your own listing." });

        var existing = await _db.Conversations.FirstOrDefaultAsync(c => c.BookId == book.Id && c.BuyerUid == uid, ct);
        if (existing is not null) return Ok(new { id = existing.Id });

        if (book.Status != "Available") return Conflict(new { message = "This listing is no longer available." });
        if (await _firebase.GetRoleAsync(uid, token, ct) is null)
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Finish setting up your account to start a conversation." });
        if (await _access.IsBlockedAsync(uid, book.SellerId, ct))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "You can't message this seller." });

        var now = DateTime.UtcNow;
        var conversation = new Conversation
        {
            Id = Guid.NewGuid(),
            BookId = book.Id,
            SellerUid = book.SellerId,
            BuyerUid = uid,
            BookTitle = book.Title,
            BookImageUrl = book.ImageUrl,
            BookPrice = book.Price,
            CreatedAt = now,
            LastMessageAt = now
        };
        _db.Conversations.Add(conversation);
        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException)
        {
            // Two tabs raced; the unique (book, buyer) index let one win.
            var winner = await _db.Conversations.AsNoTracking().FirstAsync(c => c.BookId == book.Id && c.BuyerUid == uid, ct);
            return Ok(new { id = winner.Id });
        }
        return Created($"api/chat/conversations/{conversation.Id}", new { id = conversation.Id });
    }

    [HttpGet("conversations")]
    public async Task<IActionResult> ListConversations(CancellationToken ct)
    {
        var uid = Uid;
        var conversations = await _db.Conversations
            .Where(c => c.SellerUid == uid || c.BuyerUid == uid)
            .OrderByDescending(c => c.LastMessageAt)
            .Take(100)
            .ToListAsync(ct);

        var result = new List<object>();
        foreach (var c in conversations)
        {
            var last = await _db.Messages.Where(m => m.ConversationId == c.Id)
                .OrderByDescending(m => m.Seq).FirstOrDefaultAsync(ct);
            var lastRead = await _db.ReadStates.Where(r => r.ConversationId == c.Id && r.Uid == uid)
                .Select(r => r.LastReadSeq).FirstOrDefaultAsync(ct);
            var unread = await _db.Messages.CountAsync(
                m => m.ConversationId == c.Id && m.SenderUid != uid && m.Seq > lastRead, ct);
            var other = c.OtherParticipant(uid);
            var otherReadSeq = await _db.ReadStates.Where(r => r.ConversationId == c.Id && r.Uid == other)
                .Select(r => r.LastReadSeq).FirstOrDefaultAsync(ct);
            var blockedByMe = await _db.Blocks.AnyAsync(b => b.BlockerUid == uid && b.BlockedUid == other, ct);
            var blocked = blockedByMe || await _db.Blocks.AnyAsync(b => b.BlockerUid == other && b.BlockedUid == uid, ct);

            result.Add(new
            {
                id = c.Id,
                bookId = c.BookId,
                bookTitle = c.BookTitle,
                bookImageUrl = c.BookImageUrl,
                bookPrice = c.BookPrice,
                otherUid = other,
                myRole = c.SellerUid == uid ? "Seller" : "Buyer",
                lastMessageAt = c.LastMessageAt,
                unread,
                lastReadSeq = lastRead,
                otherReadSeq,
                blocked,
                blockedByMe,
                lastMessage = last is null ? null : new { seq = last.Seq, senderUid = last.SenderUid, envelope = last.Envelope, createdAt = last.CreatedAt }
            });
        }
        return Ok(result);
    }

    [HttpGet("conversations/{id:guid}/messages")]
    public async Task<IActionResult> Messages(Guid id, [FromQuery] long? beforeSeq, [FromQuery] int limit = 50, CancellationToken ct = default)
    {
        var conversation = await _access.GetForParticipantAsync(id, Uid, ct);
        if (conversation is null) return NotFound();

        limit = Math.Clamp(limit, 1, 100);
        var query = _db.Messages.Where(m => m.ConversationId == id);
        if (beforeSeq is { } before) query = query.Where(m => m.Seq < before);

        var page = await query.OrderByDescending(m => m.Seq).Take(limit).ToListAsync(ct);
        page.Reverse();
        return Ok(page.Select(m => new
        {
            seq = m.Seq,
            senderUid = m.SenderUid,
            senderDeviceId = m.SenderDeviceId,
            clientMessageId = m.ClientMessageId,
            envelope = m.Envelope,
            createdAt = m.CreatedAt
        }));
    }

    // ---- safety ----------------------------------------------------------------------------

    [HttpPost("blocks")]
    public async Task<IActionResult> BlockUser([FromBody] BlockRequest request, CancellationToken ct)
    {
        var uid = Uid;
        if (!Ids.IsSafe(request.Uid) || request.Uid == uid) return BadRequest(new { message = "Invalid request." });

        // You can only block someone you actually share a conversation with.
        var shared = await _db.Conversations.AnyAsync(
            c => (c.SellerUid == uid && c.BuyerUid == request.Uid) || (c.BuyerUid == uid && c.SellerUid == request.Uid), ct);
        if (!shared) return NotFound();

        if (!await _db.Blocks.AnyAsync(b => b.BlockerUid == uid && b.BlockedUid == request.Uid, ct))
        {
            _db.Blocks.Add(new Block { BlockerUid = uid, BlockedUid = request.Uid, CreatedAt = DateTime.UtcNow });
            await _db.SaveChangesAsync(ct);
        }
        return NoContent();
    }

    [HttpPost("reports")]
    public async Task<IActionResult> ReportConversation([FromBody] ReportRequest request, CancellationToken ct)
    {
        var conversation = await _access.GetForParticipantAsync(request.ConversationId, Uid, ct);
        if (conversation is null) return NotFound();
        if (string.IsNullOrWhiteSpace(request.Reason) || request.Reason.Length > 500
            || (request.Evidence?.Length ?? 0) > 256 * 1024)
            return BadRequest(new { message = "Invalid report." });

        _db.Reports.Add(new Report
        {
            ConversationId = conversation.Id,
            ReporterUid = Uid,
            Reason = request.Reason.Trim(),
            Evidence = request.Evidence ?? "",
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync(ct);
        return NoContent();
    }
}
