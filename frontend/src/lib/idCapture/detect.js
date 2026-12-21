/**
 * Smart ID capture — local, deterministic document frame analysis (no AI, no network).
 *
 * Works on a downscaled grayscale copy of each camera frame:
 *  1. Sobel gradients;
 *  2. for each side of the on-screen ID-card guide, scan lines across a search band and keep
 *     the strongest edge response per scan line;
 *  3. RANSAC + least-squares line fit per side → intersect neighbouring lines → 4 corners;
 *  4. quality metrics inside the detected quad: sharpness (variance of Laplacian), exposure
 *     (mean luma), glare (share of clipped highlights), size vs guide, aspect vs ID-1 (85.6×54 mm).
 * Stability across frames is tracked by createCaptureTracker(). Frames never leave the device.
 */

export const ID1_ASPECT = 85.6 / 54; // ≈ 1.585

export const GUIDANCE = Object.freeze({
  NO_DOCUMENT: "no_document",
  MOVE_CLOSER: "move_closer",
  MOVE_FARTHER: "move_farther",
  CORNERS_HIDDEN: "corners_hidden",
  IMPROVE_LIGHTING: "improve_lighting",
  TOO_BRIGHT: "too_bright",
  AVOID_GLARE: "avoid_glare",
  BLURRY: "blurry",
  HOLD_STEADY: "hold_steady",
  READY: "ready",
});

export const DEFAULT_THRESHOLDS = Object.freeze({
  minEdge: 18, // minimum gradient magnitude for an edge sample (0..~1442 scale /4)
  minInlierRatio: 0.45,
  minAreaRatio: 0.55, // quad area / guide area
  maxAreaRatio: 1.35,
  aspectTolerance: 0.22,
  minSharpness: 9, // contrast-normalised Laplacian energy (see measureQuality)
  minMean: 55,
  maxMean: 215,
  maxGlare: 0.025,
  stableFrames: 6,
  stableMotion: 0.012, // mean corner motion / frame width
});

/** Guide rectangle (ID-1 landscape) centred in a frame of width×height. */
export function guideRect(width, height, fill = 0.82) {
  let w = width * fill;
  let h = w / ID1_ASPECT;
  if (h > height * fill) {
    h = height * fill;
    w = h * ID1_ASPECT;
  }
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

/** RGBA (Uint8ClampedArray) → luma Float32Array at the same size. */
export function toGray(rgba, width, height) {
  const g = new Float32Array(width * height);
  for (let i = 0, p = 0; i < g.length; i += 1, p += 4) {
    g[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return g;
}

/** Box-downscale an RGBA frame to grayscale of target width (keeps aspect). */
export function downscaleGray(rgba, width, height, targetWidth = 360) {
  const scale = Math.min(1, targetWidth / width);
  const w = Math.max(8, Math.round(width * scale));
  const h = Math.max(8, Math.round(height * scale));
  const out = new Float32Array(w * h);
  // Chroma channel (blue − red opponent): finds card borders whose brightness matches the
  // background but whose colour does not (e.g. a dark-blue header on a dark desk).
  const chroma = new Float32Array(w * h);
  const sx = width / w;
  const sy = height / h;
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let sum = 0;
      let csum = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy += 1) {
        let p = (yy * width + x0) * 4;
        for (let xx = x0; xx < x1; xx += 1, p += 4) {
          sum += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
          csum += rgba[p + 2] - rgba[p];
          n += 1;
        }
      }
      out[y * w + x] = sum / n;
      chroma[y * w + x] = csum / n;
    }
  }
  return { gray: out, chroma, width: w, height: h, scale: w / width };
}

function blur3(gray, w, h) {
  const out = new Float32Array(gray.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const k = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
          s += gray[yy * w + xx] * k;
          n += k;
        }
      }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

function sobel(gray, w, h) {
  const gx = new Float32Array(gray.length);
  const gy = new Float32Array(gray.length);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const a = gray[i - w - 1];
      const b = gray[i - w];
      const c = gray[i - w + 1];
      const d = gray[i - 1];
      const f = gray[i + 1];
      const g = gray[i + w - 1];
      const hh = gray[i + w];
      const k = gray[i + w + 1];
      gx[i] = (c + 2 * f + k - a - 2 * d - g) / 4;
      gy[i] = (g + 2 * hh + k - a - 2 * b - c) / 4;
    }
  }
  return { gx, gy };
}

/**
 * Fit a line through points with RANSAC then least squares.
 * Horizontal-ish sides are fitted as y = m·x + c ("h"), vertical-ish as x = m·y + c ("v").
 */
export function fitLine(points, orientation, { iterations = 60, tolerance = 2, rng = Math.random } = {}) {
  if (points.length < 4) return null;
  const u = (p) => (orientation === "h" ? p.x : p.y);
  const v = (p) => (orientation === "h" ? p.y : p.x);
  let best = null;
  let bestCount = 0;
  for (let it = 0; it < iterations; it += 1) {
    const p1 = points[Math.floor(rng() * points.length)];
    const p2 = points[Math.floor(rng() * points.length)];
    if (p1 === p2 || Math.abs(u(p2) - u(p1)) < 1e-6) continue;
    const m = (v(p2) - v(p1)) / (u(p2) - u(p1));
    const c = v(p1) - m * u(p1);
    let count = 0;
    for (const p of points) if (Math.abs(v(p) - (m * u(p) + c)) <= tolerance) count += 1;
    if (count > bestCount) {
      bestCount = count;
      best = { m, c };
    }
  }
  if (!best) return null;
  const inliers = points.filter((p) => Math.abs(v(p) - (best.m * u(p) + best.c)) <= tolerance);
  // Least squares refinement on inliers.
  let su = 0;
  let sv = 0;
  let suu = 0;
  let suv = 0;
  for (const p of inliers) {
    su += u(p);
    sv += v(p);
    suu += u(p) * u(p);
    suv += u(p) * v(p);
  }
  const n = inliers.length;
  const den = n * suu - su * su;
  const m = Math.abs(den) > 1e-9 ? (n * suv - su * sv) / den : best.m;
  const c = (sv - m * su) / n;
  return { orientation, m, c, inlierRatio: n / points.length, inliers: n };
}

function intersect(hLine, vLine) {
  // y = a·x + b ; x = c·y + d  →  x = c(a·x + b) + d
  const den = 1 - vLine.m * hLine.m;
  if (Math.abs(den) < 1e-9) return null;
  const x = (vLine.m * hLine.c + vLine.c) / den;
  return { x, y: hLine.m * x + hLine.c };
}

function polygonArea(q) {
  let a = 0;
  for (let i = 0; i < q.length; i += 1) {
    const p = q[i];
    const n = q[(i + 1) % q.length];
    a += p.x * n.y - n.x * p.y;
  }
  return Math.abs(a) / 2;
}

function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = Math.sign(cross);
    if (!sign) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function pointInQuad(px, py, q) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i, i += 1) {
    const xi = q[i].x;
    const yi = q[i].y;
    const xj = q[j].x;
    const yj = q[j].y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Edge samples along one guide side. Per scan line the search band is walked from OUTSIDE the
 * card inwards and the first strong local maximum is taken (≥ 45 % of the band's peak), so
 * printed text or photo edges inside the card never win over the card boundary.
 */
function sampleSide(side, guide, grad, w, h, minEdge) {
  const { gx, gy } = grad;
  const pts = [];
  const horizontal = side === "top" || side === "bottom";
  const span = horizontal ? guide.w : guide.h;
  const band = (horizontal ? guide.h : guide.w) * 0.3;
  const steps = 36;
  const outsideFirst = side === "top" || side === "left" ? 1 : -1;
  for (let k = 0; k < steps; k += 1) {
    const t = 0.12 + (0.76 * k) / (steps - 1);
    const mags = [];
    let a;
    let b;
    let fixed;
    if (horizontal) {
      fixed = Math.round(guide.x + t * span);
      const edge = side === "top" ? guide.y : guide.y + guide.h;
      a = Math.max(1, Math.round(edge - band));
      b = Math.min(h - 2, Math.round(edge + band));
      for (let y = a; y <= b; y += 1) mags.push(Math.abs(gy[y * w + fixed]));
    } else {
      fixed = Math.round(guide.y + t * span);
      const edge = side === "left" ? guide.x : guide.x + guide.w;
      a = Math.max(1, Math.round(edge - band));
      b = Math.min(w - 2, Math.round(edge + band));
      for (let x = a; x <= b; x += 1) mags.push(Math.abs(gx[fixed * w + x]));
    }
    if (!mags.length) continue;
    const peak = Math.max(...mags);
    if (peak < minEdge) continue;
    const thr = Math.max(minEdge, peak * 0.45);
    const n = mags.length;
    let pos = -1;
    for (let j = 0; j < n; j += 1) {
      const i = outsideFirst > 0 ? j : n - 1 - j;
      const m = mags[i];
      if (m < thr) continue;
      // climb to the local maximum in the walking direction
      let best = i;
      let next = i + outsideFirst;
      while (next >= 0 && next < n && mags[next] >= mags[best]) {
        best = next;
        next += outsideFirst;
      }
      pos = best;
      break;
    }
    if (pos < 0) continue;
    if (horizontal) pts.push({ x: fixed, y: a + pos });
    else pts.push({ x: a + pos, y: fixed });
  }
  return pts;
}

/** Image quality metrics inside the quad (downscaled gray). */
export function measureQuality(gray, w, h, quad) {
  const xs = quad.map((p) => p.x);
  const ys = quad.map((p) => p.y);
  const x0 = Math.max(1, Math.floor(Math.min(...xs)));
  const x1 = Math.min(w - 2, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(1, Math.floor(Math.min(...ys)));
  const y1 = Math.min(h - 2, Math.ceil(Math.max(...ys)));
  let n = 0;
  let sum = 0;
  let clipped = 0;
  let lapSum = 0;
  let lapSq = 0;
  let sq = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (!pointInQuad(x + 0.5, y + 0.5, quad)) continue;
      const i = y * w + x;
      const v = gray[i];
      sum += v;
      sq += v * v;
      if (v >= 248) clipped += 1;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4 * v;
      lapSum += lap;
      lapSq += lap * lap;
      n += 1;
    }
  }
  if (!n) return { mean: 0, glare: 0, sharpness: 0, samples: 0 };
  const lapMean = lapSum / n;
  const mean = sum / n;
  const variance = Math.max(1e-6, sq / n - mean * mean);
  const lapVar = lapSq / n - lapMean * lapMean;
  return {
    mean,
    glare: clipped / n,
    // Contrast-normalised sharpness: Laplacian energy relative to the document's own contrast,
    // so a low-contrast but sharp card is not mistaken for blur (and vice versa).
    sharpness: (lapVar / variance) * 100,
    contrast: Math.sqrt(variance),
    samples: n,
  };
}

/**
 * Analyse one frame. `frame` = { data: RGBA, width, height } at camera resolution, or a
 * pre-downscaled { gray, width, height }. Corners are returned in the input frame's coordinates
 * (top-left, top-right, bottom-right, bottom-left).
 */
export function analyzeFrame(frame, { guide = null, thresholds = DEFAULT_THRESHOLDS, rng } = {}) {
  const T = { ...DEFAULT_THRESHOLDS, ...thresholds };
  let small;
  if (frame.gray) small = { gray: frame.gray, chroma: frame.chroma || null, width: frame.width, height: frame.height, scale: 1 };
  else small = downscaleGray(frame.data, frame.width, frame.height, 360);
  const { width: w, height: h, scale } = small;
  const fullGuide = guide || guideRect(frame.width, frame.height);
  const g = { x: fullGuide.x * scale, y: fullGuide.y * scale, w: fullGuide.w * scale, h: fullGuide.h * scale };
  const smooth = blur3(small.gray, w, h);
  const grad = sobel(smooth, w, h);
  if (small.chroma) {
    // Per pixel keep whichever of luma / chroma gradients is stronger.
    const cg = sobel(blur3(small.chroma, w, h), w, h);
    for (let i = 0; i < grad.gx.length; i += 1) {
      if (Math.abs(cg.gx[i]) > Math.abs(grad.gx[i])) grad.gx[i] = cg.gx[i];
      if (Math.abs(cg.gy[i]) > Math.abs(grad.gy[i])) grad.gy[i] = cg.gy[i];
    }
  }

  const sides = {};
  for (const side of ["top", "bottom", "left", "right"]) {
    const pts = sampleSide(side, g, grad, w, h, T.minEdge);
    sides[side] = fitLine(pts, side === "top" || side === "bottom" ? "h" : "v", { rng, tolerance: Math.max(1.5, w / 220) });
  }
  const missing = Object.entries(sides).filter(([, l]) => !l || l.inlierRatio < T.minInlierRatio);
  const base = { guide: fullGuide, corners: null, metrics: null, confidence: 0 };
  if (missing.length >= 3) return { ...base, guidance: GUIDANCE.NO_DOCUMENT };
  if (missing.length) return { ...base, guidance: GUIDANCE.CORNERS_HIDDEN, missingSides: missing.map(([k]) => k) };

  const quadSmall = [
    intersect(sides.top, sides.left),
    intersect(sides.top, sides.right),
    intersect(sides.bottom, sides.right),
    intersect(sides.bottom, sides.left),
  ];
  if (quadSmall.some((p) => !p) || !isConvex(quadSmall)) return { ...base, guidance: GUIDANCE.NO_DOCUMENT };
  const corners = quadSmall.map((p) => ({ x: p.x / scale, y: p.y / scale }));
  const outside = quadSmall.some((p) => p.x < 1 || p.y < 1 || p.x > w - 2 || p.y > h - 2);

  const topW = dist(quadSmall[0], quadSmall[1]);
  const botW = dist(quadSmall[3], quadSmall[2]);
  const leftH = dist(quadSmall[0], quadSmall[3]);
  const rightH = dist(quadSmall[1], quadSmall[2]);
  const aspect = (topW + botW) / Math.max(1e-6, leftH + rightH);
  const areaRatio = polygonArea(quadSmall) / (g.w * g.h);
  const inlier = Math.min(...Object.values(sides).map((l) => l.inlierRatio));
  const aspectScore = Math.max(0, 1 - Math.abs(aspect - ID1_ASPECT) / ID1_ASPECT / T.aspectTolerance);
  const confidence = Math.max(0, Math.min(1, inlier * 0.6 + aspectScore * 0.4));
  const metrics = { ...measureQuality(small.gray, w, h, quadSmall), aspect, areaRatio, inlier };
  const result = { ...base, corners, metrics, confidence };

  if (outside) return { ...result, guidance: GUIDANCE.MOVE_FARTHER };
  if (aspectScore <= 0) return { ...result, guidance: GUIDANCE.NO_DOCUMENT };
  if (areaRatio < T.minAreaRatio) return { ...result, guidance: GUIDANCE.MOVE_CLOSER };
  if (areaRatio > T.maxAreaRatio) return { ...result, guidance: GUIDANCE.MOVE_FARTHER };
  if (metrics.mean < T.minMean) return { ...result, guidance: GUIDANCE.IMPROVE_LIGHTING };
  if (metrics.glare > T.maxGlare) return { ...result, guidance: GUIDANCE.AVOID_GLARE };
  if (metrics.mean > T.maxMean) return { ...result, guidance: GUIDANCE.TOO_BRIGHT };
  if (metrics.sharpness < T.minSharpness) return { ...result, guidance: GUIDANCE.BLURRY };
  return { ...result, guidance: GUIDANCE.READY };
}

/**
 * Stability tracker: READY only after `stableFrames` consecutive good frames whose corners move
 * less than `stableMotion` × frame width. Otherwise HOLD_STEADY.
 */
export function createCaptureTracker(thresholds = DEFAULT_THRESHOLDS) {
  const T = { ...DEFAULT_THRESHOLDS, ...thresholds };
  let prev = null;
  let streak = 0;
  return {
    reset() {
      prev = null;
      streak = 0;
    },
    update(result, frameWidth) {
      if (result.guidance !== GUIDANCE.READY || !result.corners) {
        prev = result.corners || null;
        streak = 0;
        return { ...result, stable: false, streak };
      }
      const motion = prev
        ? result.corners.reduce((s, p, i) => s + dist(p, prev[i]), 0) / 4 / Math.max(1, frameWidth)
        : 1;
      prev = result.corners;
      streak = motion <= T.stableMotion ? streak + 1 : 0;
      const stable = streak >= T.stableFrames;
      return { ...result, guidance: stable ? GUIDANCE.READY : GUIDANCE.HOLD_STEADY, stable, streak, motion };
    },
  };
}

/* ---------------------------------------------------------------------------------------- */
/* Perspective correction                                                                     */
/* ---------------------------------------------------------------------------------------- */

/** Homography mapping 4 src points → 4 dst points (solves the 8×8 system). */
export function homography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  // Gaussian elimination with partial pivoting.
  const n = 8;
  for (let c = 0; c < n; c += 1) {
    let piv = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    [b[c], b[piv]] = [b[piv], b[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = c + 1; r < n; r += 1) {
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k += 1) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const hv = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let s = b[r];
    for (let k = r + 1; k < n; k += 1) s -= A[r][k] * hv[k];
    hv[r] = s / A[r][r];
  }
  return [...hv, 1];
}

/** Order arbitrary 4 points as TL, TR, BR, BL. */
export function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // atan2 order from -π: TL, TR, BR, BL for a roughly axis-aligned quad
  let start = 0;
  let bestSum = Infinity;
  sorted.forEach((p, i) => {
    if (p.x + p.y < bestSum) {
      bestSum = p.x + p.y;
      start = i;
    }
  });
  return [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]);
}

/** Output size for a detected quad: ID-1 landscape, or portrait when the quad is taller. */
export function outputSizeFor(corners, longEdge = 1600) {
  const [tl, tr, br, bl] = corners;
  const wq = (dist(tl, tr) + dist(bl, br)) / 2;
  const hq = (dist(tl, bl) + dist(tr, br)) / 2;
  if (hq > wq) return { width: Math.round(longEdge / ID1_ASPECT), height: longEdge, portrait: true };
  return { width: longEdge, height: Math.round(longEdge / ID1_ASPECT), portrait: false };
}

/**
 * Perspective-correct a quad from an RGBA source into a new RGBA buffer (bilinear sampling).
 * Pure pixel resampling — document content is never altered, synthesised or "enhanced".
 */
export function warpPerspective(src, corners, outW, outH) {
  const dst = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  // Map destination → source.
  const H = homography(dst, corners);
  if (!H) return null;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const { data, width: sw, height: sh } = src;
  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const den = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / den;
      const sy = (H[3] * x + H[4] * y + H[5]) / den;
      const o = (y * outW + x) * 4;
      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) {
        out[o + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      for (let c = 0; c < 3; c += 1) {
        const top = data[i00 + c] * (1 - fx) + data[i10 + c] * fx;
        const bot = data[i01 + c] * (1 - fx) + data[i11 + c] * fx;
        out[o + c] = top * (1 - fy) + bot * fy;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, width: outW, height: outH };
}

/** Rotate an RGBA buffer by 90° steps (orientation correction). */
export function rotateRgba(img, quarterTurns) {
  const q = ((quarterTurns % 4) + 4) % 4;
  if (!q) return img;
  const { data, width: w, height: h } = img;
  const ow = q % 2 ? h : w;
  const oh = q % 2 ? w : h;
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let nx;
      let ny;
      if (q === 1) {
        nx = h - 1 - y;
        ny = x;
      } else if (q === 2) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else {
        nx = y;
        ny = w - 1 - x;
      }
      const s = (y * w + x) * 4;
      const d = (ny * ow + nx) * 4;
      out[d] = data[s];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s + 2];
      out[d + 3] = data[s + 3];
    }
  }
  return { data: out, width: ow, height: oh };
}
