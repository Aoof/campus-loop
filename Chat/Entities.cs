namespace CampusLoop.Chat;

/// <summary>A browser profile's public keys. Private keys never leave the browser.</summary>
public class Device
{
    public int Id { get; set; }
    public string Uid { get; set; } = "";
    public string DeviceId { get; set; } = "";
    public string EncPub { get; set; } = "";
    public string SigPub { get; set; } = "";
    public DateTime CreatedAt { get; set; }
    public DateTime? RevokedAt { get; set; }
}

public class Conversation
{
    public Guid Id { get; set; }
    public string BookId { get; set; } = "";
    public string SellerUid { get; set; } = "";
    public string BuyerUid { get; set; } = "";
    // Snapshot of the listing so the thread survives the listing being deleted.
    public string BookTitle { get; set; } = "";
    public string BookImageUrl { get; set; } = "";
    public decimal BookPrice { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime LastMessageAt { get; set; }

    public bool HasParticipant(string uid) => uid == SellerUid || uid == BuyerUid;
    public string OtherParticipant(string uid) => uid == SellerUid ? BuyerUid : SellerUid;
}

/// <summary>Only the encrypted envelope is stored; the server cannot read message text.</summary>
public class Message
{
    public long Seq { get; set; }
    public Guid ConversationId { get; set; }
    public string SenderUid { get; set; } = "";
    public string SenderDeviceId { get; set; } = "";
    public string ClientMessageId { get; set; } = "";
    public string Envelope { get; set; } = "";
    public DateTime CreatedAt { get; set; }
}

public class ReadState
{
    public int Id { get; set; }
    public Guid ConversationId { get; set; }
    public string Uid { get; set; } = "";
    public long LastReadSeq { get; set; }
}

public class Block
{
    public int Id { get; set; }
    public string BlockerUid { get; set; } = "";
    public string BlockedUid { get; set; } = "";
    public DateTime CreatedAt { get; set; }
}

public class Report
{
    public int Id { get; set; }
    public Guid ConversationId { get; set; }
    public string ReporterUid { get; set; } = "";
    public string Reason { get; set; } = "";
    /// <summary>Reporter-supplied envelopes plus their message keys, so moderators can read only these.</summary>
    public string Evidence { get; set; } = "";
    public DateTime CreatedAt { get; set; }
}
