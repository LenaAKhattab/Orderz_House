process.env.DATABASE_URL ||= "postgresql://unit:test@127.0.0.1:1/unit";
process.env.JWT_SECRET ||= "unit-test-secret-unit-test-secret";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const authService = require("../src/services/authService");
const rbacService = require("../src/services/rbacService");

test("identity is verified once per request and again for every new request", async (t) => {
  let lookups = 0;
  let active = true;
  t.mock.method(authService, "getUserRowByIdForAuthz", async (id) => {
    lookups += 1;
    return { id, role: "freelancer", is_active: active, email: "a@example.test", account_id: "X" };
  });
  t.mock.method(rbacService, "resolveAuthzContext", async () => ({ primaryRole: "freelancer", roles: ["freelancer"], permissions: [] }));
  const { requireAuth } = require("../src/middleware/rbacMiddleware");
  const token = jwt.sign({ sub: "5", role: "freelancer" }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const run = (req) =>
    new Promise((resolve, reject) => {
      const res = { status: (c) => ({ json: () => resolve(c) }) };
      requireAuth(req, res, (e) => (e ? reject(e) : resolve("next")));
    });
  const request = () => ({ headers: { authorization: `Bearer ${token}` }, cookies: {}, get: () => undefined, path: "/", method: "GET" });

  const first = request();
  assert.equal(await run(first), "next");
  assert.equal(await run(first), "next");
  assert.equal(lookups, 1);

  // Identity attached by anything other than the verified lookup is never trusted.
  const forged = { ...request(), auth: { userId: "1", roles: ["super_admin"] }, user: { sub: "1" } };
  assert.equal(await run(forged), "next");
  assert.equal(lookups, 2);
  assert.deepEqual(forged.auth.roles, ["freelancer"]);

  active = false;
  assert.equal(await run(request()), 403);
});
