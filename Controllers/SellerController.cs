using Microsoft.AspNetCore.Mvc;

namespace CampusLoop.Controllers;

public class SellerController : Controller
{
    public IActionResult Index()
    {
        ViewData["Title"] = "Seller Dashboard";
        return View();
    }

    public IActionResult Listings()
    {
        ViewData["Title"] = "My Listings";
        return View();
    }

    public IActionResult Inbox()
    {
        ViewData["Title"] = "Seller Inbox";
        return View();
    }
}
