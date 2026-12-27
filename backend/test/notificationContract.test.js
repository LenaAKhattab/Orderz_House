/**
 * Static contract of notification producers (no DB):
 *  - priority literals are ones notificationService accepts (anything else throws and the row is lost);
 *  - every literal type has a title/message in the web type catalog.
 *
 * Run: node --test test/notificationContract.test.js
 */
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "src");
const LOCALES = path.join(__dirname, "..", "..", "frontend", "src", "locales");
const ALLOWED_PRIORITIES = new Set(["low", "medium", "high", "critical"]);

function sourceFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".js") ? [{ file: path.relative(SRC, full), src: fs.readFileSync(full, "utf8") }] : [];
  });
}

const files = sourceFiles();

/** String literals of `<name>: "x"` and `<name>: cond ? "x" : "y"` (one line). */
function literalsOf(src, name) {
  const out = [];
  for (const m of src.matchAll(new RegExp(`\\b${name}:\\s*([^\\n]*)`, "g"))) {
    const expr = m[1];
    const direct = expr.match(/^["'`]([^"'`$]*)["'`]/);
    const ternary = expr.match(/^[^"'`,{}]*\?\s*["'`]([^"'`$]*)["'`]\s*:\s*["'`]([^"'`$]*)["'`]/);
    const values = direct ? [direct[1]] : ternary ? [ternary[1], ternary[2]] : [];
    for (const value of values) out.push({ value, index: m.index });
  }
  return out;
}

/** A notification payload: the type literal is followed by its own title within the same object. */
function emittedTypes() {
  const found = new Map();
  for (const { file, src } of files) {
    for (const { value, index } of literalsOf(src, "type")) {
      if (!/^[a-z]+(?:[._][a-z]+)+$/.test(value)) continue;
      const after = src.slice(index + 5, index + 400).split(/\btype:/)[0];
      const isPayload = /\btitle\b/.test(after) && /\bmessage\b/.test(after);
      if (isPayload && !found.has(value)) found.set(value, file);
    }
    if (/staffOperationsNotificationService\.js$/.test(file)) {
      for (const m of src.matchAll(/^\s+[A-Z_]+: "([a-z.]+)",$/gm)) found.set(m[1], file);
    }
  }
  return found;
}

describe("notification producers contract", () => {
  it("uses only priorities accepted by notificationService", () => {
    const bad = files.flatMap(({ file, src }) =>
      literalsOf(src, "priority")
        .filter(({ value }) => !ALLOWED_PRIORITIES.has(value))
        .map(({ value, index }) => `${file}:${src.slice(0, index).split("\n").length} "${value}"`),
    );
    assert.deepEqual(bad, []);
  });

  it("has catalog text for every emitted literal type in all locales", () => {
    const types = emittedTypes();
    for (const known of ["order.bid.submitted", "pantry_bid_accepted", "staff.identity.submitted", "user.account.restricted"]) {
      assert.ok(types.has(known), `scanner no longer finds ${known}`);
    }
    for (const locale of ["ar", "en", "de", "nl", "ro"]) {
      const catalog = JSON.parse(fs.readFileSync(path.join(LOCALES, locale, "notificationTypes.json"), "utf8")).types;
      const missing = [...types]
        .filter(([type]) => {
          const entry = catalog[type.replace(/\./g, "_")];
          return !entry?.title || !entry?.message;
        })
        .map(([type, file]) => `${type} (${file})`);
      assert.deepEqual(missing, [], `missing in ${locale}`);
    }
  });
});
