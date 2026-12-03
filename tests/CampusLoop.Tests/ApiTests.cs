using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;

namespace CampusLoop.Tests;

public class ApiTests : IClassFixture<ChatFactory>
{
    private readonly ChatFactory _factory;

    public ApiTests(ChatFactory factory) => _factory = factory;

    // ---- authentication ----------------------------------------------------------------------

    [Fact]
    public async Task Requests_without_a_token_are_rejected()
    {
        var response = await _factory.CreateClient().GetAsync("/api/chat/conversations");
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Unverified_email_is_forbidden()
    {
        var client = _factory.ClientFor("u-" + Random64.Id(), emailVerified: false);
        var response = await client.GetAsync("/api/chat/conversations");
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Token_for_another_project_is_rejected()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", ChatFactory.Token("u1", audience: "some-other-project"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/chat/conversations")).StatusCode);
    }

    [Fact]
    public async Task Token_signed_with_a_foreign_key_is_rejected()
    {
        var foreign = new SymmetricSecurityKey(System.Text.Encoding.UTF8.GetBytes("a-completely-different-signing-key-0123456789"));
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", ChatFactory.Token("u1", key: foreign));
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/chat/conversations")).StatusCode);
    }

    [Fact]
    public async Task Expired_token_is_rejected()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", ChatFactory.Token("u1", lifetime: TimeSpan.FromMinutes(-30)));
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/chat/conversations")).StatusCode);
    }

    // ---- book search (audit H2) --------------------------------------------------------------

    [Fact]
    public async Task Book_search_requires_login()
    {
        var response = await _factory.CreateClient().GetAsync("/Book/Search?isbn=9780131103627");
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Book_search_rejects_a_bad_isbn_without_calling_out()
    {
        var client = _factory.ClientFor("u-" + Random64.Id());
        var response = await client.GetAsync("/Book/Search?isbn=123");
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    // ---- devices -----------------------------------------------------------------------------

    [Fact]
    public async Task Device_id_cannot_be_claimed_by_another_user()
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var mallory = _factory.ClientFor("mallory-" + Random64.Id());
        var deviceId = await Scenario.RegisterDeviceAsync(alice);

        var response = await mallory.PostAsJsonAsync("/api/chat/devices",
            new { deviceId, encPub = Random64.Key(), sigPub = Random64.Key() });
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Device_keys_are_immutable()
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var deviceId = await Scenario.RegisterDeviceAsync(alice);

        var response = await alice.PostAsJsonAsync("/api/chat/devices",
            new { deviceId, encPub = Random64.Key(), sigPub = Random64.Key() });
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Device_registration_is_idempotent_for_the_same_keys()
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var body = new { deviceId = Random64.Id(), encPub = Random64.Key(), sigPub = Random64.Key() };
        Assert.Equal(HttpStatusCode.OK, (await alice.PostAsJsonAsync("/api/chat/devices", body)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await alice.PostAsJsonAsync("/api/chat/devices", body)).StatusCode);
    }

    [Theory]
    [InlineData("bad id with spaces", "AAAA", "AAAA")]
    [InlineData("ok-id", "not base64!!", "AAAA")]
    [InlineData("ok-id", "AAAA", "")]
    public async Task Malformed_device_registration_is_rejected(string deviceId, string encPub, string sigPub)
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var response = await alice.PostAsJsonAsync("/api/chat/devices", new { deviceId, encPub, sigPub });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task A_user_can_have_at_most_five_active_devices_and_removing_one_frees_a_slot()
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var ids = new List<string>();
        for (var i = 0; i < 5; i++) ids.Add(await Scenario.RegisterDeviceAsync(alice));

        var sixth = await alice.PostAsJsonAsync("/api/chat/devices",
            new { deviceId = Random64.Id(), encPub = Random64.Key(), sigPub = Random64.Key() });
        Assert.Equal(HttpStatusCode.Conflict, sixth.StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, (await alice.DeleteAsync($"/api/chat/devices/{ids[0]}")).StatusCode);
        var again = await alice.PostAsJsonAsync("/api/chat/devices",
            new { deviceId = Random64.Id(), encPub = Random64.Key(), sigPub = Random64.Key() });
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
    }

    [Fact]
    public async Task Only_the_owner_can_remove_a_device()
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var mallory = _factory.ClientFor("mallory-" + Random64.Id());
        var deviceId = await Scenario.RegisterDeviceAsync(alice);

        Assert.Equal(HttpStatusCode.NotFound, (await mallory.DeleteAsync($"/api/chat/devices/{deviceId}")).StatusCode);
    }

    [Fact]
    public async Task A_removed_device_cannot_be_registered_again()
    {
        var alice = _factory.ClientFor("alice-" + Random64.Id());
        var body = new { deviceId = Random64.Id(), encPub = Random64.Key(), sigPub = Random64.Key() };
        await alice.PostAsJsonAsync("/api/chat/devices", body);
        await alice.DeleteAsync($"/api/chat/devices/{body.deviceId}");

        Assert.Equal(HttpStatusCode.Conflict, (await alice.PostAsJsonAsync("/api/chat/devices", body)).StatusCode);
    }

    // ---- conversations -----------------------------------------------------------------------

    [Fact]
    public async Task Buyer_can_start_a_conversation_and_it_is_idempotent()
    {
        var s = await Scenario.CreateAsync(_factory);
        var again = await s.Buyer.PostAsJsonAsync("/api/chat/conversations", new { bookId = s.BookId });
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        var id = (await again.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        Assert.Equal(s.ConversationId, id);

        var count = await _factory.WithDb(db => db.Conversations.CountAsync(c => c.BookId == s.BookId));
        Assert.Equal(1, count);
    }

    [Fact]
    public async Task Conversation_snapshots_the_listing()
    {
        var s = await Scenario.CreateAsync(_factory);
        var conversation = await _factory.WithDb(db => db.Conversations.SingleAsync(c => c.Id == s.ConversationId));
        Assert.Equal("Calculus", conversation.BookTitle);
        Assert.Equal(25m, conversation.BookPrice);
        Assert.Equal(s.SellerUid, conversation.SellerUid);
        Assert.Equal(s.BuyerUid, conversation.BuyerUid);
    }

    [Fact]
    public async Task Seller_cannot_message_themselves_about_their_own_listing()
    {
        var s = await Scenario.CreateAsync(_factory, startConversation: false);
        var response = await s.Seller.PostAsJsonAsync("/api/chat/conversations", new { bookId = s.BookId });
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Sellers_can_start_conversations_on_other_sellers_listings()
    {
        var s = await Scenario.CreateAsync(_factory, startConversation: false);
        var otherSeller = "seller-" + Random64.Id();
        _factory.Firebase.Roles[otherSeller] = "Seller";
        var response = await _factory.ClientFor(otherSeller)
            .PostAsJsonAsync("/api/chat/conversations", new { bookId = s.BookId });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Users_without_a_profile_cannot_start_conversations()
    {
        var s = await Scenario.CreateAsync(_factory, startConversation: false);
        var response = await _factory.ClientFor("norole-" + Random64.Id())
            .PostAsJsonAsync("/api/chat/conversations", new { bookId = s.BookId });
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Theory]
    [InlineData("Sold")]
    [InlineData("Unavailable")]
    public async Task Conversations_cannot_be_started_on_unavailable_listings(string status)
    {
        var s = await Scenario.CreateAsync(_factory, startConversation: false, status: status);
        var response = await s.Buyer.PostAsJsonAsync("/api/chat/conversations", new { bookId = s.BookId });
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Missing_listing_is_404_and_unsafe_ids_are_400()
    {
        var s = await Scenario.CreateAsync(_factory, startConversation: false);
        Assert.Equal(HttpStatusCode.NotFound,
            (await s.Buyer.PostAsJsonAsync("/api/chat/conversations", new { bookId = "does-not-exist" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await s.Buyer.PostAsJsonAsync("/api/chat/conversations", new { bookId = "../users" })).StatusCode);
    }

    [Fact]
    public async Task Conversation_survives_the_listing_being_removed()
    {
        var s = await Scenario.CreateAsync(_factory);
        _factory.Firebase.Books.Remove(s.BookId);

        var list = await s.Buyer.GetFromJsonAsync<JsonElement>("/api/chat/conversations");
        Assert.Contains(list.EnumerateArray(), c => c.GetProperty("id").GetGuid() == s.ConversationId
            && c.GetProperty("bookTitle").GetString() == "Calculus");
    }

    // ---- authorization: strangers get 404, never 403 ----------------------------------------

    [Fact]
    public async Task Strangers_cannot_read_messages_or_device_keys_and_get_404()
    {
        var s = await Scenario.CreateAsync(_factory);
        var stranger = _factory.ClientFor("stranger-" + Random64.Id());

        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync($"/api/chat/conversations/{s.ConversationId}/messages")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync($"/api/chat/conversations/{s.ConversationId}/devices")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync($"/api/chat/conversations/{Guid.NewGuid()}/messages")).StatusCode);

        var list = await stranger.GetFromJsonAsync<JsonElement>("/api/chat/conversations");
        Assert.Equal(0, list.GetArrayLength());
    }

    [Fact]
    public async Task Participants_see_both_sides_device_keys()
    {
        var s = await Scenario.CreateAsync(_factory);
        var devices = await s.Seller.GetFromJsonAsync<JsonElement>($"/api/chat/conversations/{s.ConversationId}/devices");
        var ids = devices.EnumerateArray().Select(d => d.GetProperty("deviceId").GetString()).ToHashSet();
        Assert.Contains(s.SellerDevice, ids);
        Assert.Contains(s.BuyerDevice, ids);
    }

    [Fact]
    public async Task Revoked_devices_are_not_handed_out()
    {
        var s = await Scenario.CreateAsync(_factory);
        await s.Seller.DeleteAsync($"/api/chat/devices/{s.SellerDevice}");
        var devices = await s.Buyer.GetFromJsonAsync<JsonElement>($"/api/chat/conversations/{s.ConversationId}/devices");
        Assert.DoesNotContain(devices.EnumerateArray(), d => d.GetProperty("deviceId").GetString() == s.SellerDevice);
    }

    // ---- blocking and reporting --------------------------------------------------------------

    [Fact]
    public async Task Cannot_block_someone_you_never_talked_to()
    {
        var s = await Scenario.CreateAsync(_factory);
        var response = await s.Buyer.PostAsJsonAsync("/api/chat/blocks", new { uid = "random-" + Random64.Id() });
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Blocking_is_idempotent_and_prevents_new_conversations()
    {
        var s = await Scenario.CreateAsync(_factory);
        Assert.Equal(HttpStatusCode.NoContent, (await s.Seller.PostAsJsonAsync("/api/chat/blocks", new { uid = s.BuyerUid })).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await s.Seller.PostAsJsonAsync("/api/chat/blocks", new { uid = s.BuyerUid })).StatusCode);

        var secondBook = "book-" + Random64.Id();
        _factory.Firebase.Books[secondBook] = new CampusLoop.Chat.BookInfo(secondBook, s.SellerUid, "Physics", "", 10m, "Available");
        var response = await s.Buyer.PostAsJsonAsync("/api/chat/conversations", new { bookId = secondBook });
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Conversation_list_says_who_blocked_whom()
    {
        var s = await Scenario.CreateAsync(_factory);
        var before = (await s.Buyer.GetFromJsonAsync<JsonElement>("/api/chat/conversations"))[0];
        Assert.False(before.GetProperty("blocked").GetBoolean());
        Assert.False(before.GetProperty("blockedByMe").GetBoolean());
        Assert.Equal(0, before.GetProperty("lastReadSeq").GetInt64());

        await s.Seller.PostAsJsonAsync("/api/chat/blocks", new { uid = s.BuyerUid });

        var seller = (await s.Seller.GetFromJsonAsync<JsonElement>("/api/chat/conversations"))[0];
        Assert.True(seller.GetProperty("blocked").GetBoolean());
        Assert.True(seller.GetProperty("blockedByMe").GetBoolean());
        var buyer = (await s.Buyer.GetFromJsonAsync<JsonElement>("/api/chat/conversations"))[0];
        Assert.True(buyer.GetProperty("blocked").GetBoolean());
        Assert.False(buyer.GetProperty("blockedByMe").GetBoolean());
    }

    [Fact]
    public async Task Reports_are_stored_for_participants_only()
    {
        var s = await Scenario.CreateAsync(_factory);
        var ok = await s.Buyer.PostAsJsonAsync("/api/chat/reports",
            new { conversationId = s.ConversationId, reason = "Spam", evidence = "[]" });
        Assert.Equal(HttpStatusCode.NoContent, ok.StatusCode);

        var stranger = _factory.ClientFor("stranger-" + Random64.Id());
        var denied = await stranger.PostAsJsonAsync("/api/chat/reports",
            new { conversationId = s.ConversationId, reason = "Spam", evidence = "[]" });
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);

        var bad = await s.Buyer.PostAsJsonAsync("/api/chat/reports",
            new { conversationId = s.ConversationId, reason = "", evidence = "[]" });
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }
}
