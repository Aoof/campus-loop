// Listing limits. These mirror database.rules.json so the forms can explain a problem
// instead of the database answering "permission denied". Pure: no Firebase imports.

export const LISTING_LIMITS = Object.freeze({
    title: 200,
    description: 5000,
    edition: 50,
    author: 200,
    isbn: 20,
    publisher: 200,
    publicationYear: 4,
    imageUrl: 2000,
    maxPrice: 10000
});

const LABELS = {
    title: "Title",
    description: "Description",
    edition: "Edition",
    author: "Author",
    isbn: "ISBN",
    publisher: "Publisher",
    publicationYear: "Publication year",
    imageUrl: "Image URL"
};

// Cuts text to a limit (used when Google Books fills in a longer description than we allow).
export function clip(value, limit) {
    const text = String(value ?? "");
    return text.length > limit ? text.slice(0, limit) : text;
}

// Returns a message for the first problem, or null when the fields are fine.
// Expects trimmed strings and a numeric price (NaN when empty).
export function validateListing(fields) {
    const { title, description, price, condition, category } = fields;

    if (!title || !description || Number.isNaN(price) || !condition || !category) {
        return "Please complete all required listing fields.";
    }
    if (price < 0 || price > LISTING_LIMITS.maxPrice) {
        return `Price must be between 0 and ${LISTING_LIMITS.maxPrice.toLocaleString("en-CA")}.`;
    }

    for (const key of Object.keys(LABELS)) {
        const value = fields[key] ?? "";
        if (value.length > LISTING_LIMITS[key]) {
            return `${LABELS[key]} must be ${LISTING_LIMITS[key].toLocaleString("en-CA")} characters or fewer.`;
        }
    }

    const imageUrl = fields.imageUrl ?? "";
    if (imageUrl && !imageUrl.startsWith("https://")) {
        return "Image URL must start with https://.";
    }
    return null;
}

// Newest-first ordering key. New listings carry a server-set listedAt; older ones only createdAt.
export function listedTime(book) {
    if (typeof book.listedAt === "number") return book.listedAt;
    const parsed = Date.parse(book.createdAt || "");
    return Number.isNaN(parsed) ? 0 : parsed;
}
