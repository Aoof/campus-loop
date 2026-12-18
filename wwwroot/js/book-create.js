import {
    db,
    push,
    ref,
    set,
    serverTimestamp
} from "./firebase.js";
import { requireUser, friendlyError, apiFetch } from "./session.js";
import { LISTING_LIMITS, clip, validateListing } from "./listing-rules.js";

const form = document.getElementById("create-book-form");
const error = document.getElementById("error");
const lookup = document.getElementById("book-lookup");
const lookupInput = document.getElementById("book-isbn-lookup");
const lookupButton = document.getElementById("lookup-book");
const searchStatus = document.getElementById("book-search-status");
const searchResults = document.getElementById("book-search-results");

function normalizeIsbn(value) {
    return value.replace(/[^0-9x]/gi, "").toUpperCase();
}

function setSearchStatus(message, isError) {
    searchStatus.textContent = message;
    searchStatus.classList.toggle("text-danger", isError);
    searchStatus.classList.toggle("text-secondary", !isError);
}

function fillBookFields(item, searchedIsbn) {
    const info = item.volumeInfo || {};
    const identifiers = info.industryIdentifiers || [];
    const isbn = identifiers.find(function (identifier) {
        return normalizeIsbn(identifier.identifier || "") === searchedIsbn;
    });

    form.elements["Title"].value = info.title || "";
    form.elements["Author"].value = (info.authors || []).join(", ");

    if (info.description) {
        form.elements["Description"].value = clip(
            new DOMParser().parseFromString(info.description, "text/html").body.textContent.trim(),
            LISTING_LIMITS.description);
    }

    form.elements["ISBN"].value = isbn ? isbn.identifier : searchedIsbn;
    form.elements["Publisher"].value = info.publisher || "";

    const publicationYear = (info.publishedDate || "").match(/\d{4}/);
    form.elements["PublicationYear"].value = publicationYear ? publicationYear[0] : "";

    if (!form.elements["Edition"].value.trim() && info.edition) {
        form.elements["Edition"].value = info.edition;
    }

    const coverUrl = info.imageLinks && (info.imageLinks.thumbnail || info.imageLinks.smallThumbnail);
    if (coverUrl) {
        form.elements["ImageUrl"].value = coverUrl.replace(/^http:/i, "https:");
    }

    searchResults.replaceChildren();
    searchResults.classList.add("d-none");
    setSearchStatus("Book details filled in. Review and edit them, including the edition, before creating your listing.", false);
}

lookupButton.addEventListener("click", async function () {
    const isbn = normalizeIsbn(lookupInput.value);
    searchResults.replaceChildren();
    searchResults.classList.add("d-none");

    if (isbn.length !== 10 && isbn.length !== 13) {
        setSearchStatus("Enter a valid-length ISBN-10 or ISBN-13. You can also fill in the fields manually.", true);
        return;
    }

    lookupButton.disabled = true;
    setSearchStatus("Searching Google Books...", false);

    try {
        const response = await apiFetch(`/Book/Search?isbn=${encodeURIComponent(isbn)}`);
        if (!response.ok) {
            let detail = `Book lookup returned HTTP ${response.status}.`;
            if ((response.headers.get("content-type") || "").includes("json")) {
                const errorData = await response.json();
                detail = errorData.message || detail;
            }
            throw new Error(detail);
        }

        const data = await response.json();
        const items = data.items || [];
        const exactMatches = items.filter(function (item) {
            const identifiers = (item.volumeInfo && item.volumeInfo.industryIdentifiers) || [];
            return identifiers.some(function (identifier) {
                return normalizeIsbn(identifier.identifier || "") === isbn;
            });
        });

        if (exactMatches.length === 0) {
            const message = items.length
                ? "Google Books returned possible results, but none confirmed this exact ISBN. Check the edition and enter details manually."
                : "No exact ISBN match found. Check the ISBN or enter the book details manually.";
            setSearchStatus(message, false);
            return;
        }

        if (exactMatches.length === 1) {
            fillBookFields(exactMatches[0], isbn);
            return;
        }

        exactMatches.forEach(function (item) {
            const info = item.volumeInfo || {};
            const button = document.createElement("button");
            button.type = "button";
            button.className = "list-group-item list-group-item-action";
            button.textContent = [info.title, (info.authors || []).join(", ")].filter(Boolean).join(" — ");
            button.addEventListener("click", function () {
                fillBookFields(item, isbn);
            });
            searchResults.appendChild(button);
        });
        searchResults.classList.remove("d-none");
        setSearchStatus("More than one exact ISBN match was returned. Choose the correct record or enter details manually.", false);
    } catch (searchError) {
        setSearchStatus(`Book lookup failed: ${searchError.message} You can still enter the details manually.`, true);
    } finally {
        lookupButton.disabled = false;
    }
});

function readListingFields(form) {
    const value = name => form.elements[name].value.trim();
    return {
        title: value("Title"),
        edition: value("Edition"),
        author: value("Author"),
        description: value("Description"),
        price: parseFloat(form.elements["Price"].value),
        condition: form.elements["Condition"].value,
        category: form.elements["Category"].value,
        imageUrl: value("ImageUrl"),
        isbn: value("ISBN"),
        publisher: value("Publisher"),
        publicationYear: value("PublicationYear")
    };
}

function showError(text) {
    error.textContent = text;
    error.classList.remove("d-none");
}

const { user } = await requireUser({ role: "Seller" });

form.addEventListener("submit", async function (event) {
    event.preventDefault();
    error.classList.add("d-none");

    const fields = readListingFields(form);
    const problem = validateListing(fields);
    if (problem) {
        showError(problem);
        return;
    }

    const submitButton = form.querySelector("button[type=submit]");
    submitButton.disabled = true;

    try {
        const newRef = push(ref(db, "books"));
        const now = new Date().toISOString();

        await set(newRef, {
            id: newRef.key,
            sellerId: user.uid,
            title: fields.title,
            edition: fields.edition,
            author: fields.author,
            description: fields.description,
            price: fields.price,
            condition: fields.condition,
            category: fields.category,
            imageUrl: fields.imageUrl,
            isbn: fields.isbn,
            publisher: fields.publisher,
            publicationYear: fields.publicationYear,
            status: "Available",
            createdAt: now,
            updatedAt: now,
            listedAt: serverTimestamp()
        });

        sessionStorage.setItem("bookMessage", "Listing created successfully.");
        window.location.href = "/Seller/Listings";
    } catch (firebaseError) {
        showError(friendlyError(firebaseError));
        submitButton.disabled = false;
    }
});
