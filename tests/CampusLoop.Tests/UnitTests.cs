using CampusLoop.Chat;

namespace CampusLoop.Tests;

public class SendRateLimiterTests
{
    [Fact]
    public void Allows_the_limit_then_blocks_until_the_window_passes()
    {
        var now = new DateTime(2026, 12, 2, 12, 0, 0, DateTimeKind.Utc);
        var limiter = new SendRateLimiter(() => now);

        for (var i = 0; i < ChatLimits.SendsPerWindow; i++) Assert.True(limiter.TryAcquireSend("u1"));
        Assert.False(limiter.TryAcquireSend("u1"));
        Assert.True(limiter.TryAcquireSend("u2")); // limits are per user

        now = now.Add(ChatLimits.SendWindow).AddSeconds(1);
        Assert.True(limiter.TryAcquireSend("u1"));
    }

    [Fact]
    public void Typing_is_throttled_per_conversation()
    {
        var now = DateTime.UtcNow;
        var limiter = new SendRateLimiter(() => now);
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();

        Assert.True(limiter.TryAcquireTyping("u1", a));
        Assert.False(limiter.TryAcquireTyping("u1", a));
        Assert.True(limiter.TryAcquireTyping("u1", b));

        now = now.Add(ChatLimits.TypingInterval);
        Assert.True(limiter.TryAcquireTyping("u1", a));
    }
}

public class IdsTests
{
    [Theory]
    [InlineData("-P7sx0DZyDq1ymgNhOjQ", true)]
    [InlineData("abc_DEF-123", true)]
    [InlineData("", false)]
    [InlineData("../users", false)]
    [InlineData("a/b", false)]
    [InlineData("a b", false)]
    [InlineData("a?auth=x", false)]
    public void Only_firebase_safe_ids_are_accepted(string value, bool expected) =>
        Assert.Equal(expected, Ids.IsSafe(value));

    [Fact]
    public void Null_is_not_safe() => Assert.False(Ids.IsSafe(null));
}
