import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// The Dutch catalog once shipped half-translated German sentences ("Diese Aktion ist niet beschikbar").
const GERMAN = /\b(Sie|Ihr|Ihre|Ihren|erneut|Diese|Dieses|Dieser|nicht|und|wird|wurde|werden|für|eine|einen|einer|Aktion|Konto|Fehler|bereits|ist)\b/;
const dir = new URL("./nl/", import.meta.url);

test("Dutch texts contain no German", () => {
  const bad = [];
  const walk = (node, path) => {
    if (typeof node === "string") {
      if (GERMAN.test(node)) bad.push(`${path}: ${node}`);
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`);
    }
  };
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    walk(JSON.parse(fs.readFileSync(new URL(f, dir), "utf8")), f);
  }
  assert.deepEqual(bad, []);
});
