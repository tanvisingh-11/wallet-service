'use strict';

/** Escape one CSV cell (RFC 4180) and neutralise spreadsheet formula injection. */
function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  // A cell starting with = + - @ is run as a formula by Excel/Sheets. Negative
  // numbers are fine; any other such text gets a leading apostrophe.
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvRow = (cells) => `${cells.map(csvCell).join(',')}\n`;

module.exports = { csvCell, csvRow };
