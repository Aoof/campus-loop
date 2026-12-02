using Microsoft.AspNetCore.Mvc;

namespace CampusLoop.Controllers;

public class BuyerController : Controller
{
    public IActionResult Index()
    {
        ViewData["Title"] = "Buyer Dashboard";
        return View();
    }
}
