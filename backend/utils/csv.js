"use strict";

// ONE place that turns rows into CSV text for every admin export (P4 Step 6).
//
// Why it exists: a spreadsheet treats a cell that starts with = + - @ (and a tab or carriage return) as a FORMULA. A player who
// types  =HYPERLINK("http://evil","click")  as their team name would otherwise run code on the admin's computer when the
// export is opened. Every text value therefore goes through csvCell(), which
//   - puts a single quote in front of anything that could start a formula (the quote is the spreadsheet's own "this is text"
//     marker; it is not shown in the cell),
//   - replaces control characters with a space (so a value cannot break a row or hide text),
//   - always wraps text in double quotes and doubles any quote inside it.
// Real numbers (money, counts) are written as numbers and are never changed, so totals still add up in the spreadsheet.
// Dates are written as ISO text, booleans as true/false, missing values as an empty cell.
//
// Nothing here knows about bookings, money or roles: callers decide WHICH columns exist and what they contain.

// Built from strings so that no invisible character sits inside this source file.
const INVISIBLE = "\\s\\u0000-\\u001F\\u007F-\\u009F\\u00A0\\u200B-\\u200F\\u2028\\u2029\\uFEFF";
const FORMULA_START = new RegExp(`^[${INVISIBLE}]*[=+\\-@|\\uFF1D\\uFF0B\\uFF0D\\uFF20]`);
const CONTROL = new RegExp("[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029]", "g");
const MAX_CELL = 2000;

function csvCell(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : `"${value.toISOString()}"`;
    let text;
    if (typeof value === "string") text = value;
    else { try { text = String(value); } catch { text = ""; } }
    if (text.length > MAX_CELL) text = text.slice(0, MAX_CELL);
    if (FORMULA_START.test(text)) text = `'${text}`;
    text = text.replace(CONTROL, " ").replace(/"/g, '""');
    return `"${text}"`;
}

// columns: [{ header: "Amount", value: (row) => row.amount }, ...]
function toCsv(columns, rows, { bom = true } = {}) {
    const lines = [columns.map((c) => csvCell(String(c.header))).join(",")];
    for (const row of rows) lines.push(columns.map((c) => csvCell(c.value(row))).join(","));
    return (bom ? "﻿" : "") + lines.join("\r\n") + "\r\n";
}

module.exports = { csvCell, toCsv, FORMULA_START };
