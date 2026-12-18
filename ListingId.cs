using System.Text.RegularExpressions;

namespace CampusLoop;

/// <summary>Listing ids are Firebase push keys (letters, digits, "-" and "_"). Anything else is not a listing.</summary>
public static partial class ListingId
{
    [GeneratedRegex("^[A-Za-z0-9_-]{1,64}$")]
    private static partial Regex Pattern();

    public static bool IsValid(string? id) => id is not null && Pattern().IsMatch(id);
}
