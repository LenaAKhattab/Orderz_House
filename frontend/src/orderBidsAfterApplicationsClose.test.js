import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("client offers button stays available after applications close", () => {
  const src = read("./components/orders/ClientOrderCardCompact.jsx");
  const block = src.slice(src.indexOf("const showBiddingOffersButton"), src.indexOf("const assignedActive"));
  assert.doesNotMatch(block, /isOpenForPool/);
  assert.match(block, /open_for_bids/);
  assert.match(block, /isPublished/);
  assert.match(block, /!orderHasAssignment\(order\)/);
});

test("admin award controls (cards and table) stay available after applications close", () => {
  const src = read("./pages/dashboard/AdminOrdersPage.jsx");
  for (const name of ["shouldShowBidAward", "tableShowBids"]) {
    const from = src.indexOf(`const ${name} =`);
    const block = src.slice(from, src.indexOf(";", from));
    assert.doesNotMatch(block, /isOpenForPool/);
    assert.match(block, /open_for_bids/);
    assert.match(block, /!o\?\.assignedFreelancerId/);
  }
});
