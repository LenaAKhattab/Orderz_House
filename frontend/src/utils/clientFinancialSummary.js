/** Client financial page: totals over every order of the client, not only the first page. */

const PAGE_SIZE = 200; // API maximum
const MAX_PAGES = 50;

export async function loadAllClientOrders(listOrders) {
  const byId = new Map();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await listOrders({ limit: PAGE_SIZE, offset: page * PAGE_SIZE });
    const list = res?.data?.orders ?? res?.orders;
    const orders = Array.isArray(list) ? list : [];
    // Keyed by id: an order created while loading shifts the next page by one.
    for (const o of orders) byId.set(String(o.id), o);
    if (orders.length < PAGE_SIZE) break;
  }
  return [...byId.values()];
}

export function summarizeClientFinancials(orders = []) {
  let totalPaid = 0;
  let pendingPayment = 0;
  let unpaid = 0;
  for (const o of orders) {
    const pay = String(o?.paymentStatus || "");
    const status = String(o?.orderStatus || "");
    if (pay === "paid") {
      // The amount actually paid; bidding orders have no budget.
      const n = Number(o?.paymentAmount ?? 0);
      if (Number.isFinite(n)) totalPaid += n;
    }
    if (["pending_payment", "awaiting_payment_after_bid_selection"].includes(status)) pendingPayment += 1;
    if (Boolean(o?.paymentRequired) && pay === "unpaid" && status !== "completed") unpaid += 1;
  }
  return { totalPaid: Math.round(totalPaid * 1000) / 1000, pendingPayment, unpaid };
}
