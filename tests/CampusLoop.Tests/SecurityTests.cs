using CampusLoop.Chat;
using Microsoft.AspNetCore.SignalR.Client;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace CampusLoop.Tests;

public class SecurityHeaderTests : IClassFixture<ChatFactory>
{
    private readonly ChatFactory _factory;

    public SecurityHeaderTests(ChatFactory factory) => _factory = factory;

    [Theory]
    [InlineData("/")]
    [InlineData("/User/Login")]
    [InlineData("/Home/Privacy")]
    public async Task Pages_carry_a_strict_csp_and_hardening_headers(string path)
    {
        var response = await _factory.CreateClient().GetAsync(path);
        response.EnsureSuccessStatusCode();

        var csp = response.Headers.GetValues("Content-Security-Policy").Single();
        Assert.Contains("script-src 'self' 'nonce-", csp);
        Assert.Contains("object-src 'none'", csp);
        Assert.Contains("frame-ancestors 'none'", csp);
        Assert.Contains("base-uri 'self'", csp);

        // No directive may allow inline code or eval.
        Assert.DoesNotContain("unsafe-inline", csp);
        Assert.DoesNotContain("unsafe-eval", csp);

        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("same-origin", response.Headers.GetValues("Cross-Origin-Opener-Policy").Single());
        Assert.Equal("strict-origin-when-cross-origin", response.Headers.GetValues("Referrer-Policy").Single());
        Assert.Contains("camera=()", response.Headers.GetValues("Permissions-Policy").Single());
    }

    [Fact]
    public async Task The_nonce_changes_per_response_and_matches_the_import_map()
    {
        var client = _factory.CreateClient();
        var nonces = new List<string>();
        for (var i = 0; i < 2; i++)
        {
            var response = await client.GetAsync("/User/Login");
            var csp = response.Headers.GetValues("Content-Security-Policy").Single();
            var nonce = Regex.Match(csp, "'nonce-([^']+)'").Groups[1].Value;
            var html = await response.Content.ReadAsStringAsync();

            Assert.Contains($"<script type=\"importmap\" nonce=\"{nonce}\">", html);
            Assert.Contains("\"integrity\"", html);
            nonces.Add(nonce);
        }
        Assert.NotEqual(nonces[0], nonces[1]);
    }

    [Fact]
    public async Task Pages_contain_no_inline_script_without_the_nonce_and_no_inline_styles()
    {
        foreach (var path in new[] { "/", "/User/Login", "/User/Register", "/Home/Privacy" })
        {
            var html = await _factory.CreateClient().GetStringAsync(path);
            foreach (Match tag in Regex.Matches(html, @"<script(?![^>]*\bsrc=)[^>]*>"))
                Assert.Contains("nonce=", tag.Value);
            Assert.DoesNotContain(" style=\"", html);
            Assert.DoesNotContain("<style", html);
        }
    }

    [Fact]
    public async Task Privacy_page_states_the_limits_of_the_encryption()
    {
        var html = await _factory.CreateClient().GetStringAsync("/Home/Privacy");
        Assert.Contains("Who talks to whom", html);
        Assert.Contains("The page's own code", html);
    }
}

/// <summary>Collects every log line the app writes so tests can search them.</summary>
public sealed class CapturingLoggerProvider : ILoggerProvider
{
    private readonly List<string> _lines = new();
    public IReadOnlyList<string> Lines { get { lock (_lines) return _lines.ToArray(); } }

    public ILogger CreateLogger(string categoryName) => new Capture(this);
    public void Dispose() { }

    private sealed class Capture(CapturingLoggerProvider owner) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            var text = formatter(state, exception) + (exception is null ? "" : "\n" + exception);
            lock (owner._lines) owner._lines.Add(text);
        }
    }
}

public class LeakTests : IClassFixture<LeakTests.LoggedFactory>
{
    public class LoggedFactory : ChatFactory
    {
        public CapturingLoggerProvider Logs { get; } = new();

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureLogging(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(Logs));
        }
    }

    private readonly LoggedFactory _factory;

    public LeakTests(LoggedFactory factory) => _factory = factory;

    [Fact]
    public async Task Tokens_and_message_bodies_never_reach_the_logs_or_the_database_file()
    {
        var scenario = await Scenario.CreateAsync(_factory);
        var token = ChatFactory.Token(scenario.BuyerUid);
        var canary = "canary-ciphertext-" + Random64.Id();

        // The server only ever sees an opaque envelope; the canary stands in for its ciphertext.
        var clientId = Random64.Id();
        var envelope = scenario.BuyerEnvelope(clientId).Replace("Y2lwaGVydGV4dA==", canary);
        // A hub connection puts the token in the query string, the riskiest place for it to be logged.
        var hub = _factory.Connect(scenario.BuyerUid);
        await hub.StartAsync();
        await hub.InvokeAsync<SendResult>("SendMessage", scenario.ConversationId, clientId, scenario.BuyerDevice, envelope);
        await hub.StopAsync();
        await hub.DisposeAsync();

        var logs = string.Join("\n", _factory.Logs.Lines);
        Assert.NotEmpty(logs);
        Assert.DoesNotContain(token, logs);
        Assert.DoesNotContain(canary, logs);
        Assert.DoesNotContain("access_token=", logs);
        Assert.DoesNotContain("Bearer ey", logs);

        // The token is never stored. The envelope is, but only as opaque text.
        await _factory.WithDb(async db =>
        {
            var stored = db.Messages.Select(m => m.Envelope).ToList();
            Assert.Contains(stored, e => e.Contains(canary));
            Assert.DoesNotContain(stored, e => e.Contains(token));
            return 0;
        });
    }
}
