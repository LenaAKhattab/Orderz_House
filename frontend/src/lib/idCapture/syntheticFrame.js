/**
 * Synthetic SPECIMEN frames for tests and controlled camera fixtures. No real documents.
 * Draws a light ID-1 card with dark "text" bars, in perspective, over a textured background.
 */
export function renderSyntheticFrame({
  width = 960,
  height = 540,
  corners, // TL, TR, BR, BL in frame coordinates
  background = 70,
  card = 215,
  noise = 6,
  glare = null, // { x, y, r } in frame coords
  brightness = 1,
  seed = 7,
} = {}) {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const data = new Uint8ClampedArray(width * height * 4);
  const inv = corners ? invHomographyUnit(corners) : null;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let v = background + ((x >> 4) + (y >> 4)) % 2 * 8 + (rnd() - 0.5) * noise;
      if (inv) {
        const den = inv[6] * x + inv[7] * y + inv[8];
        const u = (inv[0] * x + inv[1] * y + inv[2]) / den;
        const w = (inv[3] * x + inv[4] * y + inv[5]) / den;
        if (u >= 0 && u <= 1 && w >= 0 && w <= 1) {
          v = card + (rnd() - 0.5) * noise;
          // photo box + text bars (content that must be preserved)
          if (u > 0.06 && u < 0.3 && w > 0.2 && w < 0.85) v = 120;
          const row = Math.floor(w * 10);
          if (u > 0.38 && u < 0.92 && row >= 2 && row <= 8 && row % 2 === 0 && (Math.floor(u * 60) % 7 !== 0)) v = 40;
        }
      }
      if (glare) {
        const d = Math.hypot(x - glare.x, y - glare.y);
        if (d < glare.r) v = 255;
      }
      v *= brightness;
      const o = (y * width + x) * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
  }
  return { data, width, height };
}

/** Homography frame → unit square for the card quad. */
function invHomographyUnit(c) {
  // Solve unit square → quad, then invert numerically by solving quad → unit directly.
  const src = c;
  const dst = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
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
  for (let col = 0; col < 8; col += 1) {
    let p = col;
    for (let r = col + 1; r < 8; r += 1) if (Math.abs(A[r][col]) > Math.abs(A[p][col])) p = r;
    [A[col], A[p]] = [A[p], A[col]];
    [b[col], b[p]] = [b[p], b[col]];
    for (let r = col + 1; r < 8; r += 1) {
      const f = A[r][col] / A[col][col];
      for (let k = col; k < 8; k += 1) A[r][k] -= f * A[col][k];
      b[r] -= f * b[col];
    }
  }
  const h = new Array(8).fill(0);
  for (let r = 7; r >= 0; r -= 1) {
    let sum = b[r];
    for (let k = r + 1; k < 8; k += 1) sum -= A[r][k] * h[k];
    h[r] = sum / A[r][r];
  }
  return [...h, 1];
}

export function boxBlurRgba(img, radius = 4) {
  const { data, width: w, height: h } = img;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let s = 0;
      let n = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -radius; dx <= radius; dx += 1) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          s += data[(yy * w + xx) * 4];
          n += 1;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = out[o + 1] = out[o + 2] = s / n;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}
