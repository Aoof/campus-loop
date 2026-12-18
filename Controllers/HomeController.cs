using System.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using CampusLoop.Models;

namespace CampusLoop.Controllers;

public class HomeController : Controller
{
    private readonly ILogger<HomeController> _logger;

    public HomeController(ILogger<HomeController> logger)
    {
        _logger = logger;
    }

    public IActionResult Index()
    {
        return View();
    }

    public IActionResult Privacy()
    {
        return View();
    }

    // Friendly pages for bare 404s (re-executed by UseStatusCodePagesWithReExecute).
    [Route("Home/Status/{code:int}")]
    public IActionResult Status(int code)
    {
        Response.StatusCode = code == 404 ? 404 : code is >= 400 and < 600 ? code : 404;
        ViewData["Title"] = code == 404 ? "Page not found" : "Something went wrong";
        return View(code);
    }

    [ResponseCache(Duration = 0, Location = ResponseCacheLocation.None, NoStore = true)]
    public IActionResult Error()
    {
        return View(new ErrorViewModel { RequestId = Activity.Current?.Id ?? HttpContext.TraceIdentifier });
    }
}
