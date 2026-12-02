using System.ComponentModel.DataAnnotations;

namespace CampusLoop.Models;

public class Book
{
    public string Id { get; set; } = "";

    [Required]
    [Display(Name = "Title")]
    public string Title { get; set; } = "";

    [Display(Name = "Author")]
    public string Author { get; set; } = "";

    [Display(Name = "Edition")]
    public string Edition { get; set; } = "";

    [Required]
    [Display(Name = "Description")]
    public string Description { get; set; } = "";

    [Required]
    [Range(0, double.MaxValue)]
    [Display(Name = "Price")]
    public decimal Price { get; set; }

    [Required]
    [Display(Name = "Condition")]
    public string Condition { get; set; } = "";

    [Required]
    [Display(Name = "Category")]
    public string Category { get; set; } = "";

    [Display(Name = "Image URL")]
    public string ImageUrl { get; set; } = "";

    [Display(Name = "ISBN")]
    public string ISBN { get; set; } = "";

    [Display(Name = "Publisher")]
    public string Publisher { get; set; } = "";

    [Display(Name = "Publication year")]
    public string PublicationYear { get; set; } = "";

    [Required]
    public string SellerId { get; set; } = "";

    [Required]
    [Display(Name = "Status")]
    public string Status { get; set; } = "Available";

    public string CreatedAt { get; set; } = "";

    public string UpdatedAt { get; set; } = "";
}