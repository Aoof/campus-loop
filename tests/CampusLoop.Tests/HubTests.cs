using System.Net.Http.Json;
using System.Text.Json;
using CampusLoop.Chat;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.EntityFrameworkCore;

namespace CampusLoop.Tests;

public class HubTests : IClassFixture<ChatFactory>
{
    private readonly ChatFactory _factory;

    public HubTests(ChatFactory factory) => _factory = factory;

    private static Task<SendResult> Send(HubConnection connection, Scenario s, string clientMessageId, string envelope,
        string? deviceId = null, Guid? conversationId = null) =>
        connection.InvokeAsync<SendResult>("SendMessage", conversationId ?? s.ConversationId, clientMessageId,
            deviceId ?? s.BuyerDevice, envelope);

    private static async Task<T> Next<T>(TaskCompletionSource<T> source) =>
        await source.Task.WaitAsync(TimeSpan.FromSeconds(10));

    // ---- connecting --------------------------------------------------------------------------

    [Fact]
    public async Task Connection_without_a_token_is_refused()
    {
        var server = _factory.Server;
        await using var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(server.BaseAddress, "/hubs/chat"), o =>
            {
                o.HttpMessageHandlerFactory = _ => server.CreateHandler();
                o.Transports = Microsoft.AspNetCore.Http.Connections.HttpTransportType.LongPolling;
            }).Build();
        await Assert.ThrowsAnyAsync<Exception>(() => connection.StartAsync());
    }

    [Fact]
    public async Task Unverified_email_cannot_connect()
    {
        await using var connection = _factory.Connect("u-" + Random64.Id(), emailVerified: false);
        await Assert.ThrowsAnyAsync<Exception>(() => connection.StartAsync());
    }

    // ---- sending and receiving ---------------------------------------------------------------

    [Fact]
    public async Task Message_reaches_both_participants_over_the_socket_and_is_stored_as_given()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await using var seller = _factory.Connect(s.SellerUid);
        var received = new TaskCompletionSource<JsonElement>();
        var echoed = new TaskCompletionSource<JsonElement>();
        seller.On<JsonElement>("MessageReceived", m => received.TrySetResult(m));
        buyer.On<JsonElement>("MessageReceived", m => echoed.TrySetResult(m));
        await buyer.StartAsync();
        await seller.StartAsync();

        var clientId = Random64.Id();
        var envelope = s.BuyerEnvelope(clientId);
        var result = await Send(buyer, s, clientId, envelope);

        var atSeller = await Next(received);
        var atBuyer = await Next(echoed);
        Assert.Equal(result.Seq, atSeller.GetProperty("seq").GetInt64());
        Assert.Equal(envelope, atSeller.GetProperty("envelope").GetString());
        Assert.Equal(s.BuyerUid, atSeller.GetProperty("senderUid").GetString());
        Assert.Equal(result.Seq, atBuyer.GetProperty("seq").GetInt64()); // sender's other tabs get it too

        var stored = await _factory.WithDb(db => db.Messages.SingleAsync(m => m.ClientMessageId == clientId));
        Assert.Equal(envelope, stored.Envelope);
    }

    [Fact]
    public async Task Retrying_the_same_client_message_id_stores_it_once()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        var clientId = Random64.Id();
        var envelope = s.BuyerEnvelope(clientId);
        var first = await Send(buyer, s, clientId, envelope);
        var second = await Send(buyer, s, clientId, envelope);

        Assert.Equal(first.Seq, second.Seq);
        Assert.Equal(1, await _factory.WithDb(db => db.Messages.CountAsync(m => m.ClientMessageId == clientId)));
    }

    [Fact]
    public async Task Stranger_cannot_send_into_a_conversation()
    {
        var s = await Scenario.CreateAsync(_factory);
        var strangerUid = "stranger-" + Random64.Id();
        var strangerDevice = await Scenario.RegisterDeviceAsync(_factory.ClientFor(strangerUid));
        await using var stranger = _factory.Connect(strangerUid);
        await stranger.StartAsync();

        var clientId = Random64.Id();
        var envelope = s.Envelope(strangerUid, strangerDevice, clientId);
        var error = await Assert.ThrowsAsync<HubException>(() => Send(stranger, s, clientId, envelope, strangerDevice));
        Assert.Contains("not found", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Cannot_send_as_someone_else()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        // Envelope claims the seller is the sender, but the connection belongs to the buyer.
        var clientId = Random64.Id();
        var forged = s.Envelope(s.SellerUid, s.SellerDevice, clientId);
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, clientId, forged, s.SellerDevice));
    }

    [Fact]
    public async Task Cannot_send_from_someone_elses_device()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        var clientId = Random64.Id();
        var envelope = s.Envelope(s.BuyerUid, s.SellerDevice, clientId);
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, clientId, envelope, s.SellerDevice));
    }

    [Fact]
    public async Task Revoked_device_cannot_send()
    {
        var s = await Scenario.CreateAsync(_factory);
        await s.Buyer.DeleteAsync($"/api/chat/devices/{s.BuyerDevice}");
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, "c1", s.Envelope(s.BuyerUid, s.BuyerDevice, "c1")));
    }

    [Fact]
    public async Task Envelope_for_a_different_conversation_is_rejected()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        var clientId = Random64.Id();
        var envelope = s.Envelope(s.BuyerUid, s.BuyerDevice, clientId, conversationId: Guid.NewGuid());
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, clientId, envelope));
    }

    [Fact]
    public async Task Envelope_cannot_wrap_keys_for_unknown_devices()
    {
        var s = await Scenario.CreateAsync(_factory);
        var outsiderDevice = await Scenario.RegisterDeviceAsync(_factory.ClientFor("outsider-" + Random64.Id()));
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        var clientId = Random64.Id();
        var envelope = s.Envelope(s.BuyerUid, s.BuyerDevice, clientId,
            recipientDevices: new[] { s.SellerDevice, s.BuyerDevice, outsiderDevice });
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, clientId, envelope));
    }

    [Fact]
    public async Task Oversized_and_malformed_envelopes_are_rejected()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, "big", new string('x', ChatLimits.MaxEnvelopeChars + 1)));
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, "junk", "not json"));
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, "empty", "{}"));
    }

    [Fact]
    public async Task Client_message_id_must_match_the_signed_header()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        var envelope = s.BuyerEnvelope("id-in-header");
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, "different-id", envelope));
    }

    [Fact]
    public async Task Sending_too_fast_is_rate_limited()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();

        for (var i = 0; i < ChatLimits.SendsPerWindow; i++)
        {
            var id = Random64.Id();
            await Send(buyer, s, id, s.BuyerEnvelope(id));
        }
        var extra = Random64.Id();
        var error = await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, extra, s.BuyerEnvelope(extra)));
        Assert.Contains("too quickly", error.Message);
    }

    [Fact]
    public async Task Blocked_users_cannot_send_in_either_direction()
    {
        var s = await Scenario.CreateAsync(_factory);
        await s.Seller.PostAsJsonAsync("/api/chat/blocks", new { uid = s.BuyerUid });
        await using var buyer = _factory.Connect(s.BuyerUid);
        await using var seller = _factory.Connect(s.SellerUid);
        await buyer.StartAsync();
        await seller.StartAsync();

        var a = Random64.Id();
        await Assert.ThrowsAsync<HubException>(() => Send(buyer, s, a, s.BuyerEnvelope(a)));
        var b = Random64.Id();
        await Assert.ThrowsAsync<HubException>(() =>
            seller.InvokeAsync<SendResult>("SendMessage", s.ConversationId, b, s.SellerDevice,
                s.Envelope(s.SellerUid, s.SellerDevice, b)));
    }

    // ---- history -----------------------------------------------------------------------------

    [Fact]
    public async Task History_is_paged_oldest_first_and_only_for_participants()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();
        var seqs = new List<long>();
        for (var i = 0; i < 5; i++)
        {
            var id = Random64.Id();
            seqs.Add((await Send(buyer, s, id, s.BuyerEnvelope(id))).Seq);
        }

        var page = await s.Seller.GetFromJsonAsync<JsonElement>($"/api/chat/conversations/{s.ConversationId}/messages?limit=2");
        Assert.Equal(new[] { seqs[3], seqs[4] }, page.EnumerateArray().Select(m => m.GetProperty("seq").GetInt64()));

        var older = await s.Seller.GetFromJsonAsync<JsonElement>(
            $"/api/chat/conversations/{s.ConversationId}/messages?limit=2&beforeSeq={seqs[3]}");
        Assert.Equal(new[] { seqs[1], seqs[2] }, older.EnumerateArray().Select(m => m.GetProperty("seq").GetInt64()));
    }

    // ---- read state and typing ---------------------------------------------------------------

    [Fact]
    public async Task Read_receipts_are_monotonic_and_clamped_to_real_messages()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await using var seller = _factory.Connect(s.SellerUid);
        var receipts = new List<long>();
        var first = new TaskCompletionSource<bool>();
        buyer.On<JsonElement>("ReadUpTo", r => { receipts.Add(r.GetProperty("seq").GetInt64()); first.TrySetResult(true); });
        await buyer.StartAsync();
        await seller.StartAsync();

        var id = Random64.Id();
        var sent = await Send(buyer, s, id, s.BuyerEnvelope(id));

        await seller.InvokeAsync("MarkRead", s.ConversationId, 999_999L); // clamped to the real latest seq
        await Next(first);
        await seller.InvokeAsync("MarkRead", s.ConversationId, 0L);       // can't go backwards
        await seller.InvokeAsync("MarkRead", s.ConversationId, sent.Seq);  // no change, no event
        await Task.Delay(200);

        Assert.Equal(new[] { sent.Seq }, receipts);
        var state = await _factory.WithDb(db => db.ReadStates.SingleAsync(r => r.ConversationId == s.ConversationId));
        Assert.Equal(sent.Seq, state.LastReadSeq);

        var list = await s.Seller.GetFromJsonAsync<JsonElement>("/api/chat/conversations");
        Assert.Equal(0, list.EnumerateArray().Single().GetProperty("unread").GetInt32());
        var buyerList = await s.Buyer.GetFromJsonAsync<JsonElement>("/api/chat/conversations");
        Assert.Equal(sent.Seq, buyerList.EnumerateArray().Single().GetProperty("otherReadSeq").GetInt64());
    }

    [Fact]
    public async Task Unread_count_reflects_messages_from_the_other_person()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await buyer.StartAsync();
        for (var i = 0; i < 3; i++)
        {
            var id = Random64.Id();
            await Send(buyer, s, id, s.BuyerEnvelope(id));
        }

        var seller = await s.Seller.GetFromJsonAsync<JsonElement>("/api/chat/conversations");
        Assert.Equal(3, seller.EnumerateArray().Single().GetProperty("unread").GetInt32());
        var buyerList = await s.Buyer.GetFromJsonAsync<JsonElement>("/api/chat/conversations");
        Assert.Equal(0, buyerList.EnumerateArray().Single().GetProperty("unread").GetInt32());
    }

    [Fact]
    public async Task Typing_reaches_only_the_other_participant_and_is_throttled()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var buyer = _factory.Connect(s.BuyerUid);
        await using var seller = _factory.Connect(s.SellerUid);
        var typing = 0;
        var first = new TaskCompletionSource<bool>();
        seller.On<JsonElement>("Typing", _ => { Interlocked.Increment(ref typing); first.TrySetResult(true); });
        var echoToSender = 0;
        buyer.On<JsonElement>("Typing", _ => Interlocked.Increment(ref echoToSender));
        await buyer.StartAsync();
        await seller.StartAsync();

        await buyer.InvokeAsync("Typing", s.ConversationId);
        await buyer.InvokeAsync("Typing", s.ConversationId); // inside the 3 s throttle
        await Next(first);
        await Task.Delay(200);

        Assert.Equal(1, typing);
        Assert.Equal(0, echoToSender);
    }

    [Fact]
    public async Task Strangers_cannot_mark_read_or_send_typing()
    {
        var s = await Scenario.CreateAsync(_factory);
        await using var stranger = _factory.Connect("stranger-" + Random64.Id());
        await stranger.StartAsync();

        await Assert.ThrowsAsync<HubException>(() => stranger.InvokeAsync("Typing", s.ConversationId));
        await Assert.ThrowsAsync<HubException>(() => stranger.InvokeAsync("MarkRead", s.ConversationId, 1L));
    }
}
