"use strict";

// Turns an internal error into text that is safe to send to a caller. Database and library error messages can reveal
// table names, field names, query shapes and file paths, so they are logged on the SERVER and never returned.
//
//   - an error the code threw ON PURPOSE for the caller (has a 4xx `status` and our own message) is passed through;
//   - a Mongoose validation / cast error becomes a plain sentence naming only the fields involved;
//   - a duplicate-key error becomes "That already exists.";
//   - anything else becomes the generic `fallback` text.

const DEFAULT_FALLBACK = "Something went wrong. Please try again.";
const INTERNAL_NAMES = new Set(["MongoServerError", "MongoError", "MongooseError", "MongoNetworkError", "MongoParseError", "TypeError", "ReferenceError", "SyntaxError", "RangeError"]);
const logged = new WeakSet();

function describe(error, fallback = DEFAULT_FALLBACK) {
    const name = error && error.name;
    if (name === "ValidationError" && error.errors && typeof error.errors === "object") {
        const fields = Object.keys(error.errors).slice(0, 8).map((f) => f.replace(/[^\w.-]/g, ""));
        return { status: 400, message: fields.length ? `Some details are missing or invalid: ${fields.join(", ")}.` : "Some details are missing or invalid.", intentional: true };
    }
    if (name === "CastError") {
        return { status: 400, message: `Invalid value for ${String(error.path || "a field").replace(/[^\w.-]/g, "")}.`, intentional: true };
    }
    if (error && error.code === 11000) {
        return { status: 409, message: "That already exists.", intentional: true };
    }
    if (error && Number.isInteger(error.status) && error.status >= 400 && error.status < 500 && typeof error.message === "string" && !INTERNAL_NAMES.has(name)) {
        return { status: error.status, message: error.message, intentional: true };
    }
    return { status: 500, message: fallback, intentional: false };
}

// The text to send. Unexpected errors are logged once (name and a short message, which stay on the server).
function safeMessage(error, fallback = DEFAULT_FALLBACK) {
    const d = describe(error, fallback);
    if (!d.intentional && error && typeof error === "object" && !logged.has(error)) {
        logged.add(error);
        console.error("Request failed:", error.name || "Error", String(error.message || "").slice(0, 300));
    } else if (!d.intentional && (!error || typeof error !== "object")) {
        console.error("Request failed:", String(error).slice(0, 300));
    }
    return d.message;
}

module.exports = { safeMessage, describe, DEFAULT_FALLBACK };
