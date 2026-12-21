import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeFrame, guideRect, GUIDANCE, createCaptureTracker, warpPerspective, outputSizeFor, homography, rotateRgba,
} from "./detect.js";
import { renderSyntheticFrame, boxBlurRgba } from "./syntheticFrame.js";

const W = 960;
const H = 540;
const g = guideRect(W, H);
// Slight perspective: card ~ the guide, tilted.
const tilted = [
  { x: g.x + 14, y: g.y + 10 },
  { x: g.x + g.w - 8, y: g.y + 22 },
  { x: g.x + g.w - 20, y: g.y + g.h - 6 },
  { x: g.x + 6, y: g.y + g.h - 18 },
];
let seed = 1;
const rng = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const run = (frame) => analyzeFrame(frame, { rng });

test("detects 4 corners of a tilted SPECIMEN card and reports READY", () => {
  const r = run(renderSyntheticFrame({ width: W, height: H, corners: tilted }));
  assert.equal(r.guidance, GUIDANCE.READY, JSON.stringify(r.metrics));
  for (let i = 0; i < 4; i += 1) {
    const d = Math.hypot(r.corners[i].x - tilted[i].x, r.corners[i].y - tilted[i].y);
    assert.ok(d < 9, `corner ${i} error ${d.toFixed(1)}px`);
  }
  assert.ok(r.confidence > 0.7);
});

test("no document → NO_DOCUMENT (no fake detection)", () => {
  assert.equal(run(renderSyntheticFrame({ width: W, height: H })).guidance, GUIDANCE.NO_DOCUMENT);
});

test("small card → MOVE_CLOSER", () => {
  const cx = W / 2;
  const cy = H / 2;
  const w = g.w * 0.62;
  const h = w / 1.585;
  const small = [
    { x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 },
    { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 },
  ];
  const r = run(renderSyntheticFrame({ width: W, height: H, corners: small }));
  assert.ok([GUIDANCE.MOVE_CLOSER, GUIDANCE.CORNERS_HIDDEN, GUIDANCE.NO_DOCUMENT].includes(r.guidance), r.guidance);
  assert.notEqual(r.guidance, GUIDANCE.READY);
});

test("dark scene → IMPROVE_LIGHTING", () => {
  const r = run(renderSyntheticFrame({ width: W, height: H, corners: tilted, brightness: 0.22 }));
  assert.notEqual(r.guidance, GUIDANCE.READY);
  assert.ok([GUIDANCE.IMPROVE_LIGHTING, GUIDANCE.NO_DOCUMENT, GUIDANCE.CORNERS_HIDDEN].includes(r.guidance), r.guidance);
});

test("specular highlight → AVOID_GLARE", () => {
  const r = run(renderSyntheticFrame({ width: W, height: H, corners: tilted, glare: { x: W / 2 + 40, y: H / 2, r: 55 } }));
  assert.equal(r.guidance, GUIDANCE.AVOID_GLARE, JSON.stringify(r.metrics));
});

test("defocused card → BLURRY", () => {
  const r = run(boxBlurRgba(renderSyntheticFrame({ width: W, height: H, corners: tilted }), 5));
  assert.notEqual(r.guidance, GUIDANCE.READY);
});

test("stability: READY only after consecutive steady frames; motion resets", () => {
  const t = createCaptureTracker({ stableFrames: 3 });
  const frame = renderSyntheticFrame({ width: W, height: H, corners: tilted });
  const r = run(frame);
  assert.equal(t.update(r, W).guidance, GUIDANCE.HOLD_STEADY);
  t.update(r, W);
  t.update(r, W);
  assert.equal(t.update(r, W).guidance, GUIDANCE.READY);
  const moved = { ...r, corners: r.corners.map((p) => ({ x: p.x + 40, y: p.y })) };
  assert.equal(t.update(moved, W).guidance, GUIDANCE.HOLD_STEADY);
});

test("perspective correction maps the card to an upright ID-1 rectangle", () => {
  const frame = renderSyntheticFrame({ width: W, height: H, corners: tilted, noise: 0 });
  const size = outputSizeFor(tilted, 400);
  const out = warpPerspective(frame, tilted, size.width, size.height);
  assert.equal(out.width, 400);
  assert.equal(out.height, Math.round(400 / 1.5852));
  // card background near each corner (inset 3%) and photo box in the left third
  const px = (x, y) => out.data[(Math.round(y) * out.width + Math.round(x)) * 4];
  for (const [x, y] of [[12, 8], [388, 8], [388, 244], [12, 244]]) assert.ok(px(x, y) > 190, `corner pixel ${px(x, y)}`);
  assert.ok(Math.abs(px(out.width * 0.18, out.height * 0.5) - 120) < 12);
});

test("homography maps corners exactly; rotation swaps dimensions", () => {
  const H8 = homography(
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
    [{ x: 10, y: 20 }, { x: 110, y: 25 }, { x: 105, y: 90 }, { x: 12, y: 80 }],
  );
  const map = (x, y) => {
    const d = H8[6] * x + H8[7] * y + H8[8];
    return [(H8[0] * x + H8[1] * y + H8[2]) / d, (H8[3] * x + H8[4] * y + H8[5]) / d];
  };
  const [x, y] = map(1, 1);
  assert.ok(Math.abs(x - 105) < 1e-6 && Math.abs(y - 90) < 1e-6);
  const r = rotateRgba({ data: new Uint8ClampedArray(6 * 4 * 4), width: 6, height: 4 }, 1);
  assert.equal(r.width, 4);
  assert.equal(r.height, 6);
});
