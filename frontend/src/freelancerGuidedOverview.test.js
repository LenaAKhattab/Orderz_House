import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cardTrainingAction,
  daysUntil,
  isUsableReadiness,
  isTrainingExempt,
  journeyProgress,
  nextPollDelay,
  progressPercent,
  resolveGuidedAction,
} from "./components/dashboard/hub/guided/guidedOverviewModel.js";

const root = new URL("..", import.meta.url);
const model = readFileSync(new URL("../backend/src/utils/freelancerReadinessModel.js", root), "utf8");
const LOCALES = ["ar", "en", "de", "nl", "ro"];
const guided = (locale) =>
  JSON.parse(readFileSync(new URL(`src/locales/${locale}/freelancerDashboard.json`, root), "utf8")).guided;

test("every blocker and action the server can send has text in every locale", () => {
  const blockers = new Set([
    ...[...model.matchAll(/add\("([a-z_]+)"/g)].map((m) => m[1]),
    ...[...model.matchAll(/: \["([a-z_]+)", (?:"[a-z_]+"|null), (?:PATHS|null)/g)].map((m) => m[1]),
    "identity_not_verified",
    "identity_rejected",
    "identity_recapture_required",
    "not_eligible",
  ]);
  const actions = new Set([
    ...[...model.matchAll(/"((?:complete|verify|choose|continue|start|restart|confirm|enter|take|review|refresh|contact|browse|wait)_[a-z_]+)"/g)].map((m) => m[1]),
  ]);
  // A readiness status, not a button.
  for (const status of ["waiting_first_order", "waiting_trial_start"]) actions.delete(status);
  assert.ok(blockers.size >= 17 && actions.size >= 18);
  for (const locale of LOCALES) {
    const copy = guided(locale);
    for (const code of blockers) assert.ok(copy.blockers[code], `${locale} blocker ${code}`);
    for (const code of actions) assert.ok(copy.actions[code]?.title, `${locale} action ${code}`);
  }
});

test("every training state and linking error has text in every locale", () => {
  const cards = readFileSync(new URL("src/components/dashboard/hub/guided/GuidedStatusCards.jsx", root), "utf8");
  const states = [...cards.match(/STATE_TEXTS = new Set\(\[([^\]]+)/)[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  const schema = JSON.parse(
    readFileSync(new URL("../backend/contracts/studyzhouse-v1-u1/schemas/qualification-snapshot.schema.json", root), "utf8"),
  );
  const links = readFileSync(new URL("../backend/src/services/studyzhouseAccountLinkService.js", root), "utf8");
  const codes = [...links.matchAll(/"(STUDYZHOUSE_[A-Z_]+)"/g)].map((m) => m[1]);
  // Shown to support staff only.
  const staffOnly = new Set(["STUDYZHOUSE_END_REASON_REQUIRED", "STUDYZHOUSE_LINK_NOT_FOUND"]);
  assert.ok(codes.length >= 12);
  for (const locale of LOCALES) {
    const { training } = guided(locale);
    for (const state of states) assert.ok(training.state[state], `${locale} ${state}`);
    assert.deepEqual(Object.keys(training.assessmentStatus).sort(), [...schema.properties.finalAssessmentStatus.enum].sort());
    const errors = JSON.parse(readFileSync(new URL(`src/locales/${locale}/apiErrors.json`, root), "utf8")).codes;
    for (const code of codes.filter((c) => !staffOnly.has(c))) assert.ok(errors[code], `${locale} ${code}`);
  }
});

test("optional training is not counted as missing progress", () => {
  const stages = [
    { key: "account", status: "complete" },
    { key: "training", status: "not_available", required: false },
  ];
  assert.deepEqual(journeyProgress(stages), { done: 1, total: 1, percent: 100 });
  stages[1].required = true;
  assert.equal(journeyProgress(stages).percent, 50);
});

test("training buttons appear only when they lead somewhere", () => {
  const yes = { entitled: true };
  assert.equal(resolveGuidedAction({ code: "start_training" }, {}, { entitled: false }).kind, "none");
  assert.deepEqual(resolveGuidedAction({ code: "start_training" }, {}, yes), { kind: "link_start", restart: false });
  assert.deepEqual(resolveGuidedAction({ code: "restart_linking" }, {}, yes), { kind: "link_start", restart: true });
  for (const code of ["confirm_training_account", "enter_confirmation_code"]) {
    assert.equal(resolveGuidedAction({ code }, { status: "link_pending" }, yes).kind, "link_code");
    assert.equal(resolveGuidedAction({ code }, { status: "link_confirm" }, yes).kind, "link_code");
    assert.equal(resolveGuidedAction({ code }, { status: "link_expired" }, yes).kind, "none");
  }
  assert.equal(resolveGuidedAction({ code: "continue_lessons" }, { continueUrl: null }).kind, "none");
  assert.equal(resolveGuidedAction({ code: "wait_for_training" }, {}).kind, "none");
  assert.equal(resolveGuidedAction({ code: "wait_for_review" }, {}).kind, "none");
});

test("missing numbers never become progress, and unknown payloads fall back", () => {
  assert.equal(progressPercent(undefined, 10), 0);
  assert.equal(progressPercent(3, 0), 0);
  assert.equal(daysUntil(null), null);
  assert.equal(isUsableReadiness({ version: 2, stages: [{}], nextAction: {} }), false);
  assert.equal(isUsableReadiness(null), false);
});

test("training can be started from its card whenever it is not the main step", () => {
  const view = (action, next, extra = {}) =>
    cardTrainingAction({
      nextAction: { code: next },
      training: { action, continueUrl: "https://studyzhouse.com/learn/c", ...extra },
      trainingEntitlement: { entitled: true },
    });
  assert.deepEqual(view("start_training", "browse_orders"), { code: "start_training" });
  assert.deepEqual(view("continue_lessons", "verify_identity"), { code: "continue_lessons" });
  assert.equal(view("start_training", "start_training"), null);
  assert.equal(view("continue_lessons", "browse_orders", { continueUrl: null }), null);
  assert.equal(view(null, "browse_orders"), null);
  assert.equal(view(undefined, "browse_orders"), null);
});

test("training steps, exemption and every linking text exist in every locale", () => {
  const steps = [...model.matchAll(/\{ key: "(link|lessons_tasks|assessment)", status/g)].map((m) => m[1]);
  assert.equal(steps.length, 3);
  const dir = "src/components/dashboard/hub/guided/";
  const source = ["TrainingLinkPanel.jsx", "useTrainingFlow.js", "FreelancerGuidedOverview.jsx"]
    .map((file) => readFileSync(new URL(dir + file, root), "utf8"))
    .join("\n");
  const keys = [...source.matchAll(/\$\{K\}\.((?:linking|consent)\.[a-zA-Z0-9]+)`/g)].map((m) => m[1]);
  assert.ok(keys.length > 20);
  for (const locale of LOCALES) {
    const copy = guided(locale);
    for (const step of steps) assert.ok(copy.steps[step], `${locale} ${step}`);
    assert.ok(copy.status.exempt && copy.training.protected);
    for (const key of [...keys, "linking.waiting", "linking.ready", "linking.paused"]) {
      const [group, name] = key.split(".");
      assert.ok(copy[group][name], `${locale} ${key}`);
    }
  }
  assert.equal(isTrainingExempt({ requirementReason: "cohort_grandfathered_eligible" }), true);
  assert.equal(isTrainingExempt({ requirementReason: "qualified" }), false);
});

test("the waiting page asks every 3 to 5 seconds and slows down when nothing answers", () => {
  assert.ok(nextPollDelay(0) >= 3000 && nextPollDelay(0) <= 5000);
  assert.ok(nextPollDelay(3) > nextPollDelay(1));
  assert.equal(nextPollDelay(50), 60000);
});

test("StudyzHouse opens in its own tab without access to this page", () => {
  const read = (file) => readFileSync(new URL(`src/components/dashboard/hub/guided/${file}`, root), "utf8");
  const flow = read("useTrainingFlow.js");
  assert.match(flow, /window\.open\("", "_blank"\)/);
  assert.match(flow, /tab\.opener = null/);
  assert.doesNotMatch(flow, /localStorage|sessionStorage|location\.assign/);
  for (const file of ["TrainingLinkPanel.jsx", "FreelancerGuidedOverview.jsx"]) {
    const links = [...read(file).matchAll(/href=\{[^}]+\}[^>]*/g)].map((m) => m[0]);
    assert.ok(links.length > 0);
    for (const link of links) assert.match(link, /target="_blank" rel="noopener noreferrer"/);
  }
});
