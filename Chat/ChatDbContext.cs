using Microsoft.EntityFrameworkCore;

namespace CampusLoop.Chat;

public class ChatDbContext : DbContext
{
    public ChatDbContext(DbContextOptions<ChatDbContext> options) : base(options) { }

    public DbSet<Device> Devices => Set<Device>();
    public DbSet<Conversation> Conversations => Set<Conversation>();
    public DbSet<Message> Messages => Set<Message>();
    public DbSet<ReadState> ReadStates => Set<ReadState>();
    public DbSet<Block> Blocks => Set<Block>();
    public DbSet<Report> Reports => Set<Report>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<Device>().HasIndex(d => d.DeviceId).IsUnique();
        model.Entity<Device>().HasIndex(d => d.Uid);

        model.Entity<Conversation>().HasIndex(c => new { c.BookId, c.BuyerUid }).IsUnique();
        model.Entity<Conversation>().HasIndex(c => c.SellerUid);
        model.Entity<Conversation>().HasIndex(c => c.BuyerUid);
        model.Entity<Conversation>().Property(c => c.BookPrice).HasConversion<double>();

        model.Entity<Message>().HasKey(m => m.Seq);
        model.Entity<Message>().Property(m => m.Seq).ValueGeneratedOnAdd();
        model.Entity<Message>().HasIndex(m => new { m.ConversationId, m.Seq });
        model.Entity<Message>().HasIndex(m => new { m.SenderUid, m.ClientMessageId }).IsUnique();

        model.Entity<ReadState>().HasIndex(r => new { r.ConversationId, r.Uid }).IsUnique();
        model.Entity<Block>().HasIndex(b => new { b.BlockerUid, b.BlockedUid }).IsUnique();
    }
}
