using CampusLoop.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace CampusLoop.Controllers;

public class BookController : Controller
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _configuration;
    private readonly ILogger<BookController> _logger;

    public BookController(
        IHttpClientFactory httpClientFactory,
        IConfiguration configuration,
        ILogger<BookController> logger)
    {
        _httpClientFactory = httpClientFactory;
        _configuration = configuration;
        _logger = logger;
    }

    public IActionResult Index()
    {
        return RedirectToAction("Listings", "Seller");
    }

    [HttpGet]
    [Authorize]
    [EnableRateLimiting("book-search")]
    public async Task<IActionResult> Search(string isbn, CancellationToken cancellationToken)
    {
        var normalizedIsbn = new string((isbn ?? "").Where(char.IsLetterOrDigit).ToArray())
            .ToUpperInvariant();

        if ((normalizedIsbn.Length != 10 && normalizedIsbn.Length != 13) ||
            normalizedIsbn.Any(character =>
                !char.IsAsciiDigit(character) && character != 'X'))
        {
            return BadRequest(new { message = "Enter a valid-length ISBN-10 or ISBN-13." });
        }

        var query = $"q=isbn:{Uri.EscapeDataString(normalizedIsbn)}&maxResults=10";
        var apiKey = _configuration["GoogleBooks:ApiKey"];
        if (!string.IsNullOrWhiteSpace(apiKey))
        {
            query += $"&key={Uri.EscapeDataString(apiKey)}";
        }

        var requestUri = $"https://www.googleapis.com/books/v1/volumes?{query}";

        try
        {
            using var response = await _httpClientFactory
                .CreateClient("GoogleBooks")
                .GetAsync(requestUri, cancellationToken);

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("Google Books lookup returned HTTP {StatusCode}.", response.StatusCode);
                return StatusCode(StatusCodes.Status502BadGateway, new
                {
                    message = "Google Books could not complete the lookup. Check the API key configuration and try again."
                });
            }

            var content = await response.Content.ReadAsStringAsync(cancellationToken);
            return Content(content, "application/json");
        }
        catch (HttpRequestException exception)
        {
            _logger.LogError(exception, "Google Books lookup failed.");
            return StatusCode(StatusCodes.Status502BadGateway, new
            {
                message = "Google Books is temporarily unavailable. You can enter the details manually."
            });
        }
        catch (OperationCanceledException exception) when (!cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning(exception, "Google Books lookup timed out.");
            return StatusCode(StatusCodes.Status504GatewayTimeout, new
            {
                message = "Google Books lookup timed out. You can enter the details manually."
            });
        }
    }

    public IActionResult Create()
    {
        return View("~/Views/Seller/Create.cshtml", new Book());
    }

    public IActionResult Edit(string id)
    {
        if (!ListingId.IsValid(id)) return NotFound();
        return View("~/Views/Seller/Edit.cshtml", new Book { Id = id });
    }

    public IActionResult Delete(string id)
    {
        if (!ListingId.IsValid(id)) return NotFound();
        return View("~/Views/Seller/Delete.cshtml", new Book { Id = id });
    }
}
