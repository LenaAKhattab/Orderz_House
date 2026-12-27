process.env.DATABASE_URL ||= "postgresql://unit:test@127.0.0.1:1/unit";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getOrdersByIds, getOrderById } = require("../src/services/ordersService");

function fakeRunner() {
  const calls = [];
  const order = (id, extra = {}) => ({ id, title: `o${id}`, category_id: 1, subcategory_id: 2, sub_subcategory_id: 3, ...extra });
  const orders = [
    order(10, { extra_category_ids: [4, 5], extra_category_details: { 4: 6 } }),
    order(11),
    order(12),
  ];
  const cat = (id) => ({ id, slug: `c${id}`, name: `C${id}`, name_en: null });
  return {
    calls,
    async query(sql, [ids]) {
      calls.push(sql);
      const has = (r) => ids.map(Number).includes(Number(r.id));
      if (/FROM orders o/.test(sql)) return { rows: orders.filter(has) };
      if (/FROM order_skills/.test(sql)) return { rows: [{ order_id: "11", id: 9, name: "s" }] };
      if (/FROM order_files/.test(sql)) return { rows: [{ id: 7, order_id: "10", original_name: "a.pdf", size_bytes: "5" }] };
      if (/FROM order_freelancer_bids/.test(sql)) return { rows: [{ id: 8, order_id: "12", amount: "3", user_id: 1 }] };
      if (/FROM categories/.test(sql)) return { rows: [cat(1), cat(4)].filter(has) };
      if (/FROM subcategories/.test(sql)) return { rows: [{ ...cat(2), category_id: 1 }] };
      if (/FROM sub_subcategories/.test(sql)) return { rows: [{ ...cat(3), subcategory_id: 2 }, { ...cat(6), subcategory_id: 2 }].filter(has) };
      throw new Error(`unexpected: ${sql}`);
    },
  };
}

test("a page of orders loads with a constant number of statements and keeps rows apart", async () => {
  const one = fakeRunner();
  await getOrderById(11, one);
  const page = fakeRunner();
  const out = await getOrdersByIds([12, 10, 999, 11], page);
  assert.equal(page.calls.length, one.calls.length);
  assert.deepEqual(out.map((o) => o.id), ["12", "10", "11"]);
  const [o12, o10, o11] = out;
  assert.equal(o12.bidsCount, 1);
  assert.equal(o10.bidsCount, 0);
  assert.deepEqual(o11.preferredSkills, [{ id: "9", name: "s" }]);
  assert.equal(o10.files[0].orderId, "10");
  assert.deepEqual(o11.files, []);
  assert.deepEqual(
    o10.extraCategories.map((e) => [e.category.id, e.category.name, e.subSubcategory?.id ?? null]),
    [["4", "C4", "6"], ["5", "5", null]],
  );
});

test("an unknown order is null", async () => {
  assert.equal(await getOrderById(999, fakeRunner()), null);
});
