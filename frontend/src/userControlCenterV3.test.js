import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, p), "utf8");
const json = (p) => JSON.parse(read(p));

const page = read("pages/dashboard/SuperAdminUsersPage.jsx");
const ws = read("pages/dashboard/superAdminUserWorkspace.jsx");
const model = read("pages/dashboard/superAdminUserWorkspaceModel.js");
const css = read("pages/dashboard/superAdminUserWorkspace.css");
const api = read("services/api.js");

function leafKeys(obj, prefix = "") {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? leafKeys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

describe("Super Admin User Control Center 3.0 — web workspace", () => {
  it("replaces the 640px drawer with a wide workspace that goes full-screen on mobile", () => {
    assert.match(page, /className="oh-sa-users-drawer oh-ucc"/);
    assert.match(css, /max-width: 1440px/);
    assert.match(css, /grid-template-columns: 220px minmax\(0, 1fr\)/);
    assert.match(css, /@media \(max-width: 960px\)[\s\S]*inset: 0/);
    // Phones: stacked card tables, no horizontal overflow.
    assert.match(css, /\.oh-ucc-table td::before[\s\S]*content: attr\(data-label\)/);
  });

  it("is role-aware: freelancer-only sections never render for clients or staff", () => {
    assert.match(model, /if \(role === "client"\) return \["overview", "personal", "orders", "financial", "audit"\]/);
    assert.match(model, /return \["overview", "personal", "audit"\]/);
    assert.match(page, /detail\.workspaceSections/);
    assert.match(page, /sections\.includes\("identity"\)/);
    assert.match(page, /sections\.includes\("training"\)/);
  });

  it("lazy-loads heavy sections from the paginated workspace endpoint with explicit states", () => {
    assert.match(api, /\/super-admin\/users\/\$\{encodeURIComponent\(userId\)\}\/workspace\/\$\{encodeURIComponent\(section\)\}/);
    assert.match(api, /timeout: 20000/);
    assert.match(model, /status: fresh \? result\.status : "loading"/);
    assert.match(model, /"not_applicable"/);
    assert.match(ws, /state\.status === "error"/);
    assert.match(ws, /oh-ucc-pager/);
  });

  it("shows explicit Not recorded / Not tracked states instead of invented values", () => {
    assert.match(ws, /<NotRecorded kind="notTracked" \/>/);
    assert.match(model, /export function displayValue/);
    assert.match(ws, /legacyRestricted/);
    assert.doesNotMatch(ws, /national_id"\s*\]/);
  });

  it("explains why a freelancer cannot receive orders", () => {
    assert.match(ws, /data-testid="ucc-ineligible-reasons"/);
    assert.match(ws, /g\.state === "failed"/);
  });

  it("reuses the canonical identity, recapture and restrictions screens", () => {
    assert.match(model, /IDENTITY_CENTER_PATH = "\/dashboard\/super-admin\/freelancer-activation-requests"/);
    assert.match(page, /data-testid="ucc-quick-recapture"/);
    assert.match(ws, /account-restrictions\?add=1&userId=/);
  });

  it("ships every UCC string in all released locales with identical key sets", () => {
    const enKeys = leafKeys(json("locales/en/users.json").ucc).sort();
    assert.ok(enKeys.length > 250);
    for (const l of ["ar", "de", "nl", "ro"]) {
      assert.deepEqual(leafKeys(json(`locales/${l}/users.json`).ucc).sort(), enKeys, l);
    }
    assert.equal(json("locales/ar/users.json").ucc.notRecorded, "غير مسجّل");
  });
});
