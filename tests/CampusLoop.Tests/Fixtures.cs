using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using CampusLoop.Chat;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace CampusLoop.Tests;

public class FakeFirebase : IFirebaseData
{
    public Dictionary<string, BookInfo> Books { get; } = new();
    public Dictionary<string, string> Roles { get; } = new();

    public Task<BookInfo?> GetBookAsync(string bookId, string callerToken, CancellationToken ct) =>
        Task.FromResult(Books.GetValueOrDefault(bookId));

    public Task<string?> GetRoleAsync(string uid, string callerToken, CancellationToken ct) =>
        Task.FromResult(Roles.GetValueOrDefault(uid));
}

public class ChatFactory : WebApplicationFactory<Program>
{
    public const string ProjectId = "test-project";
    public static readonly SymmetricSecurityKey Key =
        new(Encoding.UTF8.GetBytes("test-signing-key-test-signing-key-0123456789"));

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"campusloop-test-{Guid.NewGuid():N}.db");

    public FakeFirebase Firebase { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.UseSetting("Firebase:ProjectId", ProjectId);
        builder.UseSetting("ConnectionStrings:Chat", $"Data Source={_dbPath}");

        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IFirebaseData>();
            services.AddSingleton<IFirebaseData>(Firebase);

            // Trust our own signing key instead of fetching Google's.
            services.Configure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
            {
                options.Authority = null;
                options.MetadataAddress = null!;
                options.Configuration = new OpenIdConnectConfiguration();
                options.TokenValidationParameters.IssuerSigningKey = Key;
            });
        });
    }

    public static string Token(string uid, bool emailVerified = true, string audience = ProjectId,
        SecurityKey? key = null, TimeSpan? lifetime = null)
    {
        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = $"https://securetoken.google.com/{ProjectId}",
            Audience = audience,
            Expires = DateTime.UtcNow.Add(lifetime ?? TimeSpan.FromMinutes(30)),
            NotBefore = DateTime.UtcNow.AddMinutes(-5),
            // Firebase sends email_verified as a JSON boolean, so do the same.
            Claims = new Dictionary<string, object> { ["sub"] = uid, ["email_verified"] = emailVerified },
            SigningCredentials = new SigningCredentials(key ?? Key, SecurityAlgorithms.HmacSha256)
        };
        return new JsonWebTokenHandler().CreateToken(descriptor);
    }

    public HttpClient ClientFor(string uid, bool emailVerified = true)
    {
        var client = CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", Token(uid, emailVerified));
        return client;
    }

    public HubConnection Connect(string uid, bool emailVerified = true)
    {
        var token = Token(uid, emailVerified);
        var server = Server;
        return new HubConnectionBuilder()
            .WithUrl(new Uri(server.BaseAddress, "/hubs/chat"), options =>
            {
                options.HttpMessageHandlerFactory = _ => server.CreateHandler();
                options.Transports = HttpTransportType.WebSockets;
                options.SkipNegotiation = false;
                // WebSockets can't carry headers, so SignalR puts the token in the query string.
                options.AccessTokenProvider = () => Task.FromResult<string?>(token);
                options.WebSocketFactory = async (context, ct) =>
                {
                    // Exactly what a browser does: no headers, token in the query string.
                    var separator = string.IsNullOrEmpty(context.Uri.Query) ? "?" : "&";
                    var uri = new Uri($"{context.Uri}{separator}access_token={Uri.EscapeDataString(token)}");
                    return await server.CreateWebSocketClient().ConnectAsync(uri, ct);
                };
            })
            .Build();
    }

    public async Task<T> WithDb<T>(Func<ChatDbContext, Task<T>> action)
    {
        using var scope = Services.CreateScope();
        return await action(scope.ServiceProvider.GetRequiredService<ChatDbContext>());
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        foreach (var path in new[] { _dbPath, _dbPath + "-wal", _dbPath + "-shm" })
        {
            try { File.Delete(path); } catch (IOException) { }
        }
    }
}

public static class Random64
{
    public static string Key() => Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(65));
    public static string Id() => Guid.NewGuid().ToString("N");
}

/// <summary>A seller, a buyer, a listing and a conversation between them, each with a registered device.</summary>
public class Scenario
{
    public required ChatFactory Factory { get; init; }
    public required string SellerUid { get; init; }
    public required string BuyerUid { get; init; }
    public required string BookId { get; init; }
    public required HttpClient Seller { get; init; }
    public required HttpClient Buyer { get; init; }
    public required string SellerDevice { get; init; }
    public required string BuyerDevice { get; init; }
    public Guid ConversationId { get; set; }

    public static async Task<Scenario> CreateAsync(ChatFactory factory, bool startConversation = true, string status = "Available")
    {
        var sellerUid = "seller-" + Random64.Id();
        var buyerUid = "buyer-" + Random64.Id();
        var bookId = "book-" + Random64.Id();
        factory.Firebase.Roles[sellerUid] = "Seller";
        factory.Firebase.Roles[buyerUid] = "Buyer";
        factory.Firebase.Books[bookId] = new BookInfo(bookId, sellerUid, "Calculus", "https://img/x.png", 25m, status);

        var seller = factory.ClientFor(sellerUid);
        var buyer = factory.ClientFor(buyerUid);
        var scenario = new Scenario
        {
            Factory = factory,
            SellerUid = sellerUid,
            BuyerUid = buyerUid,
            BookId = bookId,
            Seller = seller,
            Buyer = buyer,
            SellerDevice = await RegisterDeviceAsync(seller),
            BuyerDevice = await RegisterDeviceAsync(buyer)
        };

        if (startConversation)
        {
            var response = await buyer.PostAsJsonAsync("/api/chat/conversations", new { bookId });
            response.EnsureSuccessStatusCode();
            scenario.ConversationId = (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        }
        return scenario;
    }

    public static async Task<string> RegisterDeviceAsync(HttpClient client)
    {
        var deviceId = Random64.Id();
        var response = await client.PostAsJsonAsync("/api/chat/devices",
            new { deviceId, encPub = Random64.Key(), sigPub = Random64.Key() });
        response.EnsureSuccessStatusCode();
        return deviceId;
    }

    /// <summary>A structurally valid envelope. The server never inspects the ciphertext itself.</summary>
    public string Envelope(string senderUid, string senderDeviceId, string clientMessageId,
        string[]? recipientDevices = null, Guid? conversationId = null)
    {
        recipientDevices ??= new[] { SellerDevice, BuyerDevice };
        return JsonSerializer.Serialize(new
        {
            header = new
            {
                v = 1,
                conversationId = (conversationId ?? ConversationId).ToString(),
                clientMessageId,
                senderUid,
                senderDeviceId,
                sentAt = DateTime.UtcNow
            },
            iv = "aXY=",
            ct = "Y2lwaGVydGV4dA==",
            epk = Random64.Key(),
            keys = recipientDevices.Select(d => new { deviceId = d, iv = "aXY=", wk = "d3JhcHBlZA==" }),
            sig = "c2ln"
        });
    }

    public string BuyerEnvelope(string? clientMessageId = null) =>
        Envelope(BuyerUid, BuyerDevice, clientMessageId ?? Random64.Id());
}
