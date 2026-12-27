import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { localizeExternalOrderPayload, localizeExternalOrderText } from "./externalOrderText.js";

test("system texts of WhatsApp orders follow the reader's language", () => {
  const src = fs.readFileSync(new URL("../../../backend/src/services/externalOrderIntakeService.js", import.meta.url), "utf8");
  const [, title] = src.match(/title: `(طلب خارجي[^`]*)`/);
  const [, description] = src.match(/`(تم إرسال تفاصيل هذا الطلب[^`]*)`/);
  const order = () => ({
    title: title.replace("${displayId}", "AB-12"),
    description: description.replace("${displayId}", "AB-12"),
    note: "طلب خارجي #AB-12 كتبه شخص",
  });
  for (const locale of ["en", "de", "nl", "ro"]) {
    const { data } = localizeExternalOrderPayload({ data: { orders: [order()] } }, locale);
    const [o] = data.orders;
    assert.ok(o.title.includes("#AB-12") && !/[\u0600-\u06FF]/.test(o.title + o.description), locale);
    assert.ok(o.description.includes("AB-12"));
    assert.equal(o.note, order().note);
  }
  assert.deepEqual(localizeExternalOrderPayload(order(), "ar"), order());
  assert.equal(localizeExternalOrderText("عنوان من عميل", "de"), "عنوان من عميل");
});
