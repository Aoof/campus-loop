using System.ComponentModel.DataAnnotations;

namespace CampusLoop.Models;

public class User
{
    public string Id { get; set; } = "";

    [Required]
    [StringLength(80, ErrorMessage = "Full name must be 80 characters or fewer.")]
    [Display(Name = "Full name")]
    public string FullName { get; set; } = "";

    [Required]
    [EmailAddress]
    public string Email { get; set; } = "";

    [Required]
    [DataType(DataType.Password)]
    [MinLength(6, ErrorMessage = "Password must be at least 6 characters.")]
    public string Password { get; set; } = "";

    [Required]
    [DataType(DataType.Password)]
    [Display(Name = "Confirm password")]
    [Compare(nameof(Password), ErrorMessage = "Passwords do not match.")]
    public string ConfirmPassword { get; set; } = "";

    [Required(ErrorMessage = "Choose Buyer or Seller.")]
    [Display(Name = "Account type")]
    public string Role { get; set; } = "";
}