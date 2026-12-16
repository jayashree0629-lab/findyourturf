"use strict";

// Where local settings come from.
//
//   1. backend/.env.local   YOUR machine's settings (git-ignored, never committed). Wins over everything below.
//   2. backend/.env         the committed fallback (and, on Render, the real environment variables win over both:
//                           dotenv never replaces a variable that is already set).
//
// Loading .env.local FIRST is what lets a developer point the local server at the intended database without touching
// the committed file. A missing file is simply skipped. Returns the names of the files that were found (never values).

const fs = require("fs");
const path = require("path");

function loadEnvFiles(dir, dotenv = require("dotenv")) {
    const loaded = [];
    for (const name of [".env.local", ".env"]) {
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) continue;
        dotenv.config({ path: file });
        loaded.push(name);
    }
    return loaded;
}

module.exports = { loadEnvFiles };
