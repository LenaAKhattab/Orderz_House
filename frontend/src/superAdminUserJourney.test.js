import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isLinkingUnfinished, journeyProgress } from "./components/dashboard/hub/guided/guidedOverviewModel.js";
import { adminStageState, readinessActionSpec, STAGE_ACTIONS, STATE_TONES } from "./pages/dashboard/superAdminUserJourneyModel.js";

const locale = (l) => JSON.parse(readFileSync(new URL(`./locales/${l}/users.json`, import.meta.url), "utf8"));

describe("Super Admin freelancer journey", () => {
  it("names each state; something that blocks work is never shown as completed", () => {
    assert.equal(adminStageState({ status: "complete" }), "completed");
    assert.equal(adminStageState({ status: "complete", source: "admin" }), "admin_approved");
    assert.equal(adminStageState({ status: "complete" }, [{ code: "payment_hold", blocksOrders: true }]), "blocked");
    assert.equal(adminStageState({ status: "complete" }, [{ code: "account_restricted", blocksOrders: false }]), "completed");
    assert.equal(adminStageState({ status: "action_required" }, [{ code: "identity_rejected", blocksOrders: true }]), "rejected");
    assert.equal(adminStageState({ status: "waiting" }), "pending");
    assert.equal(adminStageState({ status: "locked" }), "blocked");
    assert.equal(adminStageState({ status: "exempt" }), "exempt");
  });

  it("an approval by the company counts as a finished step and ends the linking prompts", () => {
    const stages = [{ key: "account", status: "complete" }, { key: "training", status: "complete", source: "admin", required: true }];
    assert.deepEqual(journeyProgress(stages), { done: 2, total: 2, percent: 100 });
    assert.equal(isLinkingUnfinished({ status: "link_pending", requirementReason: "admin_approved" }), false);
    assert.equal(isLinkingUnfinished({ status: "link_pending" }), true);
  });

  it("every action asks for confirmation and every text exists in five languages", () => {
    const codes = Object.values(STAGE_ACTIONS).flat();
    for (const code of codes) {
      const spec = readinessActionSpec((key) => key, code);
      assert.ok(spec.checkboxLabel);
      assert.deepEqual(spec.payload, { action: code, confirm: true });
    }
    for (const l of ["ar", "en", "de", "nl", "ro"]) {
      const users = locale(l);
      for (const code of codes) {
        assert.ok(users.journey.actions[code] && users.journey.descriptions[code], `${l} ${code}`);
        assert.ok(users.ucc.auditActions[`readiness_${code}`], `${l} audit ${code}`);
      }
      for (const state of Object.keys(STATE_TONES)) assert.ok(users.journey.state[state], `${l} ${state}`);
    }
  });
});
