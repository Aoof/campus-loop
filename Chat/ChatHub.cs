using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace CampusLoop.Chat;

public record SendResult(long Seq, DateTime CreatedAt);

[Authorize(Policy = "Verified")]
public class ChatHub : Hub
{
    private readonly ChatDbContext _db;
    private readonly ChatAccess _access;
    private readonly SendRateLimiter _limiter;

    public ChatHub(ChatDbContext db, ChatAccess access, SendRateLimiter limiter)
    {
        _db = db;
        _access = access;
        _limiter = limiter;
    }

    private string Uid => Context.UserIdentifier
        ?? throw new HubException("Not signed in.");

    // Unknown and not-yours look identical so conversation ids can't be probed.
    private async Task<Conversation> RequireConversationAsync(Guid conversationId)
    {
        return await _access.GetForParticipantAsync(conversationId, Uid, Context.ConnectionAborted)
            ?? throw new HubException("Conversation not found.");
    }

    public async Task<SendResult> SendMessage(Guid conversationId, string clientMessageId, string senderDeviceId, string envelope)
    {
        var ct = Context.ConnectionAborted;
        var uid = Uid;
        var conversation = await RequireConversationAsync(conversationId);

        if (!_limiter.TryAcquireSend(uid))
            throw new HubException("You're sending messages too quickly. Wait a moment.");

        var other = conversation.OtherParticipant(uid);
        if (await _access.IsBlockedAsync(uid, other, ct))
            throw new HubException("You can't message this person.");

        var devices = await _access.ActiveDevicesAsync(new[] { conversation.SellerUid, conversation.BuyerUid }, ct);
        var check = EnvelopeValidator.Validate(envelope, conversation, uid, senderDeviceId, devices);
        if (!check.Ok) throw new HubException(check.Error ?? "Invalid message.");
        if (check.ClientMessageId != clientMessageId) throw new HubException("Message id mismatch.");

        // A retry after a dropped connection must not duplicate the message.
        var existing = await _db.Messages.FirstOrDefaultAsync(
            m => m.SenderUid == uid && m.ClientMessageId == clientMessageId, ct);
        if (existing is not null)
        {
            if (existing.ConversationId != conversationId) throw new HubException("Message id already used.");
            return new SendResult(existing.Seq, existing.CreatedAt);
        }

        var now = DateTime.UtcNow;
        var message = new Message
        {
            ConversationId = conversationId,
            SenderUid = uid,
            SenderDeviceId = senderDeviceId,
            ClientMessageId = clientMessageId,
            Envelope = envelope,
            CreatedAt = now
        };
        _db.Messages.Add(message);
        conversation.LastMessageAt = now;
        await _db.SaveChangesAsync(ct);

        await Clients.Users(conversation.SellerUid, conversation.BuyerUid).SendAsync("MessageReceived", new
        {
            conversationId,
            seq = message.Seq,
            senderUid = uid,
            senderDeviceId,
            clientMessageId,
            envelope,
            createdAt = now
        }, ct);

        return new SendResult(message.Seq, now);
    }

    public async Task Typing(Guid conversationId)
    {
        var conversation = await RequireConversationAsync(conversationId);
        if (!_limiter.TryAcquireTyping(Uid, conversationId)) return;
        await Clients.User(conversation.OtherParticipant(Uid)).SendAsync("Typing", new { conversationId, uid = Uid });
    }

    public async Task MarkRead(Guid conversationId, long seq)
    {
        var ct = Context.ConnectionAborted;
        var uid = Uid;
        var conversation = await RequireConversationAsync(conversationId);

        var latest = await _db.Messages.Where(m => m.ConversationId == conversationId)
            .MaxAsync(m => (long?)m.Seq, ct) ?? 0;
        var target = Math.Min(seq, latest);
        if (target <= 0) return;

        var state = await _db.ReadStates.FirstOrDefaultAsync(r => r.ConversationId == conversationId && r.Uid == uid, ct);
        if (state is null)
        {
            _db.ReadStates.Add(new ReadState { ConversationId = conversationId, Uid = uid, LastReadSeq = target });
        }
        else if (target > state.LastReadSeq) // monotonic: reads never go backwards
        {
            state.LastReadSeq = target;
        }
        else
        {
            return;
        }
        await _db.SaveChangesAsync(ct);

        await Clients.User(conversation.OtherParticipant(uid))
            .SendAsync("ReadUpTo", new { conversationId, uid, seq = target }, ct);
    }
}
