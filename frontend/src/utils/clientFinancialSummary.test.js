/** Run: node --test src/utils/clientFinancialSummary.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadAllClientOrders, summarizeClientFinancials } from "./clientFinancialSummary.js";

describe("client financial summary", () => {
  it("total paid is what was paid: bidding orders count, refunded and unpaid orders do not", () => {
    const s = summarizeClientFinancials([
      { paymentStatus: "paid", budget: 10, paymentAmount: 10 },
      { paymentStatus: "paid", budget: null, paymentAmount: 40.5 },
      { paymentStatus: "refunded", budget: 99, paymentAmount: 99 },
      { paymentStatus: "unpaid", budget: 5, paymentRequired: true, orderStatus: "pending_payment" },
    ]);
    assert.deepEqual(s, { totalPaid: 50.5, pendingPayment: 1, unpaid: 1 });
  });

  it("loads every page and does not count a shifted order twice", async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ id: i }));
    const offsets = [];
    const rows = await loadAllClientOrders(async ({ limit, offset }) => {
      offsets.push(offset);
      const start = offset ? offset - 1 : 0;
      return { data: { orders: all.slice(start, start + limit) } };
    });
    assert.deepEqual(offsets, [0, 200, 400]);
    assert.equal(rows.length, 450);
  });
});
