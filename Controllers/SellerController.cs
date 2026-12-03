using Microsoft.AspNetCore.Mvc;

namespace CampusLoop.Controllers;

public class SellerController : Controller
{
    public IActionResult Index()
    {
        ViewData["Title"] = "Seller Dashboard";
        return View();
    }

    public IActionResult Join()
    {
        ViewData["Title"] = "Start selling";
        return View();
    }

    public IActionResult Listings()
    {
        ViewData["Title"] = "My Listings";
        return View();
    }

    // Old bookmarks: the inbox is now the shared Messages page.
    public IActionResult Inbox() => RedirectToAction("Index", "Messages");
}
