using System.Net;

namespace CampusLoop.Tests;

public class RouteTests : IClassFixture<ChatFactory>
{
    private readonly ChatFactory _factory;

    public RouteTests(ChatFactory factory) => _factory = factory;

    private HttpClient Client() => _factory.CreateClient(new() { AllowAutoRedirect = false });

    [Theory]
    [InlineData("/nope")]
    [InlineData("/Privacy")]
    [InlineData("/Buyer/Details")]
    public async Task Unknown_pages_get_a_styled_404_with_the_site_layout(string path)
    {
        var response = await Client().GetAsync(path);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.StartsWith("text/html", response.Content.Headers.ContentType?.MediaType is { } t ? t : "");

        var html = await response.Content.ReadAsStringAsync();
        Assert.Contains("Page not found", html);
        Assert.Contains("CampusLoop", html);
        Assert.Contains("Content-Security-Policy", string.Join(",", response.Headers.Select(h => h.Key)));
    }

    [Theory]
    [InlineData("/api/chat/unknown")]
    [InlineData("/hubs/nothing")]
    public async Task Api_and_hub_404s_stay_plain(string path)
    {
        var response = await Client().GetAsync(path);
        Assert.NotEqual(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("Page not found", body);
    }

    [Theory]
    [InlineData("/Book/Edit")]
    [InlineData("/Book/Delete")]
    [InlineData("/Book/Edit/has%2Fslash")]
    [InlineData("/Book/Delete/has%20space")]
    [InlineData("/Buyer/Details/a%2Fb")]
    [InlineData("/Buyer/Details?id=a/b")]
    public async Task Listing_pages_reject_a_missing_or_malformed_id(string path)
    {
        var response = await Client().GetAsync(path);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Theory]
    [InlineData("/Book/Edit/-NxAbc_123")]
    [InlineData("/Book/Delete/-NxAbc_123")]
    [InlineData("/Buyer/Details/-NxAbc_123")]
    [InlineData("/Buyer/Details?id=-NxAbc_123")]
    public async Task Listing_pages_render_for_a_push_key(string path)
    {
        var response = await Client().GetAsync(path);
        response.EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Details_page_carries_the_listing_id_for_the_script()
    {
        var html = await Client().GetStringAsync("/Buyer/Details?id=-NxAbc_123");
        Assert.Contains("data-id=\"-NxAbc_123\"", html);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/User/Login")]
    [InlineData("/User/Register")]
    [InlineData("/Home/Privacy")]
    [InlineData("/Messages")]
    [InlineData("/Seller/Index")]
    [InlineData("/Buyer/Books")]
    public async Task Each_page_has_exactly_one_main_landmark(string path)
    {
        var html = await Client().GetStringAsync(path);
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(html, "<main[\\s>]"));
    }

    [Fact]
    public async Task The_nav_toggle_points_at_a_real_element_and_guests_can_sign_up()
    {
        var html = await Client().GetStringAsync("/");
        Assert.Contains("id=\"navbarSupportedContent\"", html);
        Assert.Contains("aria-controls=\"navbarSupportedContent\"", html);
        Assert.Contains("/User/Register", html);
    }

    [Fact]
    public async Task Register_page_labels_account_type_and_has_an_inline_confirm_password_message()
    {
        var html = await Client().GetStringAsync("/User/Register");
        Assert.Contains("Account type", html);
        Assert.Contains("data-valmsg-for=\"ConfirmPassword\"", html);
        Assert.Contains("data-val-equalto", html);
    }
}
