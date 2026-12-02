import {
    auth,
    db,
    onAuthStateChanged,
    onValue,
    ref,
    get
} from "./firebase.js";

const message = sessionStorage.getItem("bookMessage");
if (message) {
    document.getElementById("message").textContent = message;
    document.getElementById("message").classList.remove("d-none");
    sessionStorage.removeItem("bookMessage");
}

function showError(text) {
    const error = document.getElementById("error");
    error.textContent = text;
    error.classList.remove("d-none");
}

onAuthStateChanged(auth, function (user) {
    if (!user) {
        window.location.href = "/User/Login";
        return;
    }

    get(ref(db, `users/${user.uid}`)).then(function (profileSnapshot) {
        let greetingName = "";

        if (profileSnapshot.exists()) {
            greetingName = profileSnapshot.val().fullName || "";
        }

        if (!greetingName) {
            greetingName = user.email ? user.email.split("@")[0] : "Seller";
        }

        document.getElementById("seller-greeting").textContent =
            `Hello ${greetingName}!`;
    }).catch(function (firebaseError) {
        showError(firebaseError.message);
    });

    onValue(ref(db, "books"), function (snapshot) {
        const body = document.getElementById("books-body");
        const template = document.getElementById("book-row-template");
        body.replaceChildren();

        snapshot.forEach(function (child) {
            const book = child.val();
            if (!book || book.sellerId !== user.uid) return;

            const row = template.content.cloneNode(true);
            const id = encodeURIComponent(child.key);
            const field = name => row.querySelector(`[data-field="${name}"]`);

            field("title").textContent = book.title;
            field("category").textContent = book.category;
            field("price").textContent = book.price;
            field("condition").textContent = book.condition;
            field("status").textContent = book.status;

            if (book.imageUrl) {
                field("image").src = book.imageUrl;
                field("image").alt = book.title;
                field("image").classList.remove("d-none");
            }

            field("edit").href = field("edit").dataset.url.replace("__ID__", id);
            field("delete").href = field("delete").dataset.url.replace("__ID__", id);
            body.appendChild(row);
        });
    }, function (firebaseError) {
        showError(firebaseError.message);
    });
});