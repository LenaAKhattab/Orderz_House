import { test } from "node:test";
import assert from "node:assert/strict";
import { contentProblem, pathProblem } from "./check-tracked-files.mjs";

test("blocks private and generated files, allows templates and sources", () => {
  for (const p of ["backend/uploads/orders/1/a.jpg", "backend/.tmp/x/global/pg_control", "backend/scripts/_tmpA.js", "backend/.env", "backend/.env.staging", "a/prod_dump.sql", "db.dump", "x/upload.jks", "ios/AuthKey_1.p8", "app/google-services.json", "orderz-house-firebase-adminsdk-1.json", "a.zip"])
    assert.ok(pathProblem(p), p);
  for (const p of ["backend/.env.example", "backend/.env.staging.example", "backend/sql/migrations/001_init.sql", "app/google-services.json.example", "frontend/src/i18n/keys.js", "backend/src/services/uploadService.js"])
    assert.equal(pathProblem(p), null, p);
});

test("recognises credentials but not placeholders", () => {
  const x = "a1B2c3D4e5".repeat(6);
  for (const s of [`k="sk_live_${x}"`, `whsec_${x}`, `npg_${x.slice(0, 12)}`, `-----BEGIN PRIVATE KEY-----\n${x}`]) assert.ok(contentProblem(s));
  for (const s of ["sk_test_placeholder", "whsec_xxx", "-----BEGIN PRIVATE KEY-----\\n...", "postgresql://user:password@localhost/db"]) assert.equal(contentProblem(s), null);
});
