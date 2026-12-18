
using Microsoft.AspNetCore.Mvc;

namespace CampusLoop.Controllers;

public class BuyerController : Controller
{
    public IActionResult Index()
    {
        ViewData["Title"] = "Buyer Dashboard";
        return View();
    }

    public IActionResult Books()
    {
        ViewData["Title"] = "Browse Listings";
        return View();
    }

    public IActionResult Details(string id)
    {
        if (!ListingId.IsValid(id))
        {
            return NotFound();
        }

        ViewData["Title"] = "Listing Details";
        ViewData["ListingId"] = id;
        return View();
    }
}
