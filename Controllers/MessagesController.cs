using Microsoft.AspNetCore.Mvc;

namespace CampusLoop.Controllers;

// One Messages page for buyers and sellers. Like every page here it is only a shell:
// the script signs the user in, sets up keys and talks to /api/chat and /hubs/chat.
public class MessagesController : Controller
{
    public IActionResult Index()
    {
        ViewData["Title"] = "Messages";
        return View();
    }
}
