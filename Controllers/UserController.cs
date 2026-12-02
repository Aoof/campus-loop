using CampusLoop.Models;
using Microsoft.AspNetCore.Mvc;

namespace CampusLoop.Controllers;

public class UserController : Controller
{
    public IActionResult Register()
    {
        return View(new User());
    }

    public IActionResult Login()
    {
        return View(new User());
    }
}