using System.Threading.RateLimiting;
using CampusLoop;
using CampusLoop.Chat;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;

var builder = WebApplication.CreateBuilder(args);

// Add services to the container.
builder.Services.AddControllersWithViews();
builder.Services.AddHttpClient("GoogleBooks", client =>
{
    client.Timeout = TimeSpan.FromSeconds(10);
});

// ---- Chat: Firebase ID tokens, SQLite store, SignalR ---------------------------------------
// Everything reads configuration lazily so tests (and deployments) can override it.
builder.Services.AddDbContext<ChatDbContext>((sp, options) =>
    options.UseSqlite(sp.GetRequiredService<IConfiguration>().GetConnectionString("Chat") ?? "Data Source=chat.db"));
builder.Services.AddScoped<ChatAccess>();
builder.Services.AddSingleton<SendRateLimiter>();
builder.Services.AddHttpClient<IFirebaseData, FirebaseData>(client =>
{
    client.Timeout = TimeSpan.FromSeconds(10);
});

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer();
builder.Services.AddOptions<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme)
    .Configure<IConfiguration>((options, config) =>
    {
        // Firebase ID tokens are standard JWTs signed by Google; no service-account secret is needed.
        var projectId = config["Firebase:ProjectId"]
            ?? throw new InvalidOperationException("Firebase:ProjectId is not configured.");
        options.Authority = $"https://securetoken.google.com/{projectId}";
        options.SaveToken = true;
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidIssuer = $"https://securetoken.google.com/{projectId}",
            ValidAudience = projectId,
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateLifetime = true,
            ClockSkew = TimeSpan.FromMinutes(1)
        };
        options.Events = new JwtBearerEvents
        {
            // Browsers can't set headers on a WebSocket, so SignalR sends the token in the query string.
            OnMessageReceived = context =>
            {
                var token = context.Request.Query["access_token"];
                if (!string.IsNullOrEmpty(token) && context.HttpContext.Request.Path.StartsWithSegments("/hubs/chat"))
                {
                    context.Token = token;
                }
                return Task.CompletedTask;
            }
        };
    });

builder.Services.AddAuthorization(options =>
{
    // Chat requires a verified email address.
    options.AddPolicy("Verified", policy => policy
        .RequireAuthenticatedUser()
        .RequireAssertion(context => string.Equals(
            context.User.FindFirst("email_verified")?.Value, "true", StringComparison.OrdinalIgnoreCase)));
});

builder.Services.AddSignalR(options =>
{
    options.MaximumReceiveMessageSize = 96 * 1024;
    options.EnableDetailedErrors = false;
});

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("book-search", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.Uid() ?? context.Connection.RemoteIpAddress?.ToString() ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 20,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0
        }));
});

var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    scope.ServiceProvider.GetRequiredService<ChatDbContext>().Database.EnsureCreated();
}

// Configure the HTTP request pipeline.
if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler("/Home/Error");
    // The default HSTS value is 30 days. You may want to change this for production scenarios, see https://aka.ms/aspnetcore-hsts.
    app.UseHsts();
}

app.UseHttpsRedirection();
app.UseSecurityHeaders();
// Pages get a styled error page for a bare 404; API and hub calls keep their plain status codes.
app.UseWhen(
    context => !context.Request.Path.StartsWithSegments("/api")
        && !context.Request.Path.StartsWithSegments("/hubs"),
    branch => branch.UseStatusCodePagesWithReExecute("/Home/Status/{0}"));
app.UseRouting();

app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.MapStaticAssets();

app.MapControllerRoute(
    name: "default",
    pattern: "{controller=Home}/{action=Index}/{id?}")
    .WithStaticAssets();

// Drops the socket when the 1-hour ID token expires; the client reconnects with a fresh one.
app.MapHub<ChatHub>("/hubs/chat", options => options.CloseOnAuthenticationExpiration = true);

app.Run();

public partial class Program { }
