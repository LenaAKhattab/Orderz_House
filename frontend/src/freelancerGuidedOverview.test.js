import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  daysUntil,
  isUsableReadiness,
  journeyProgress,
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
    ...[...model.matchAll(/"((?:complete|verify|choose|continue|start|confirm|take|review|renew|contact|browse|wait)_[a-z_]+)"/g)].map((m) => m[1]),
  ]);
  assert.ok(blockers.size >= 15 && actions.size >= 14);
  for (const locale of LOCALES) {
    const copy = guided(locale);
    for (const code of blockers) assert.ok(copy.blockers[code], `${locale} blocker ${code}`);
    for (const code of actions) assert.ok(copy.actions[code]?.title, `${locale} action ${code}`);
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
  assert.equal(resolveGuidedAction({ code: "start_training" }, { entitled: true, offeredCourseId: null }).kind, "none");
  assert.equal(resolveGuidedAction({ code: "start_training" }, { entitled: true, offeredCourseId: "c" }).kind, "grant");
  assert.equal(resolveGuidedAction({ code: "continue_lessons" }, { learnerUrl: null }).kind, "none");
  assert.equal(resolveGuidedAction({ code: "wait_for_review" }, {}).kind, "none");
});

test("missing numbers never become progress, and unknown payloads fall back", () => {
  assert.equal(progressPercent(undefined, 10), 0);
  assert.equal(progressPercent(3, 0), 0);
  assert.equal(daysUntil(null), null);
  assert.equal(isUsableReadiness({ version: 2, stages: [{}], nextAction: {} }), false);
  assert.equal(isUsableReadiness(null), false);
});
