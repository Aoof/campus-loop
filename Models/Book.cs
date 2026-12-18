using System.ComponentModel.DataAnnotations;

namespace CampusLoop.Models;

public class Book
{
    public string Id { get; set; } = "";

    [Required]
    [StringLength(200)]
    [Display(Name = "Title")]
    public string Title { get; set; } = "";

    [StringLength(200)]
    [Display(Name = "Author")]
    public string Author { get; set; } = "";

    [StringLength(50)]
    [Display(Name = "Edition")]
    public string Edition { get; set; } = "";

    [Required]
    [StringLength(5000)]
    [Display(Name = "Description")]
    public string Description { get; set; } = "";

    [Required]
    [Range(0, 10000)]
    [Display(Name = "Price")]
    public decimal Price { get; set; }

    [Required]
    [Display(Name = "Condition")]
    public string Condition { get; set; } = "";

    [Required]
    [Display(Name = "Category")]
    public string Category { get; set; } = "";

    [StringLength(2000)]
    [Display(Name = "Image URL")]
    public string ImageUrl { get; set; } = "";

    [StringLength(20)]
    [Display(Name = "ISBN")]
    public string ISBN { get; set; } = "";

    [StringLength(200)]
    [Display(Name = "Publisher")]
    public string Publisher { get; set; } = "";

    [StringLength(4)]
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