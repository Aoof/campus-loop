import { initializeApp } from
    "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

import {
    initializeAuth,
    indexedDBLocalPersistence,
    browserLocalPersistence,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    sendEmailVerification,
    signOut,
    onAuthStateChanged,
    deleteUser
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

import {
    getDatabase, ref, set, get, child, push, remove, onValue, update, serverTimestamp,
    query, orderByChild, equalTo
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
    apiKey: "AIzaSyCYDG_rALEn9-Einns7DH6tawKLMZcLghY",
    authDomain: "campus-loop-b2772.firebaseapp.com",
    databaseURL: "https://campus-loop-b2772-default-rtdb.firebaseio.com",
    projectId: "campus-loop-b2772",
    storageBucket: "campus-loop-b2772.firebasestorage.app",
    messagingSenderId: "933931664319",
    appId: "1:933931664319:web:15964ab74c72fab5ee170a",
    measurementId: "G-95S66KDZ5R"
};

const app = initializeApp(firebaseConfig);

// Email/password only, so no popup/redirect resolver: getAuth() would add one, and on mobile
// browsers that resolver loads Google's gapi script, which our CSP (correctly) blocks.
export const auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence]
});
export const db = getDatabase(app);

export {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    sendEmailVerification,
    signOut,
    onAuthStateChanged,
    deleteUser,
    ref,
    set,
    get,
    child,
    push,
    remove,
    onValue,
    update,
    serverTimestamp,
    query,
    orderByChild,
    equalTo
};
