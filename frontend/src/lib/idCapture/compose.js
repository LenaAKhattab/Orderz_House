/**
 * Browser helpers for the guided capture: frame grabbing, perspective-corrected crop, JPEG
 * encoding and an on-demand A4 (2480×3508) combined preview. Everything stays in memory on the
 * device; nothing is uploaded until the user explicitly submits.
 */
import { warpPerspective, outputSizeFor, rotateRgba } from "./detect.js";

export const A4_WIDTH = 2480;
export const A4_HEIGHT = 3508;

export function grabFrame(video, maxWidth = null) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = maxWidth ? Math.min(1, maxWidth / vw) : 1;
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, w, h);
  return { canvas, image: ctx.getImageData(0, 0, w, h), scale };
}

export function rgbaToCanvas(img) {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext("2d").putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return canvas;
}

/** Perspective-correct the selected quad; portrait quads are rotated to landscape. */
export function cropDocument(image, corners, { longEdge = 1600, extraTurns = 0 } = {}) {
  const size = outputSizeFor(corners, longEdge);
  let out = warpPerspective(image, corners, size.width, size.height);
  if (!out) return null;
  const turns = (size.portrait ? 3 : 0) + extraTurns;
  if (turns % 4) out = rotateRgba(out, turns);
  return out;
}

export function canvasToJpegFile(canvas, name, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("encode_failed"));
          return;
        }
        resolve(new File([blob], name, { type: "image/jpeg", lastModified: Date.now() }));
      },
      "image/jpeg",
      quality,
    );
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/**
 * A4 portrait sheet: front on the upper half, back on the lower half, centred, aspect preserved.
 * Same layout as the admin export engine (no text added on the freelancer preview).
 */
export async function composeA4Preview({ frontUrl, backUrl, labels = {} }) {
  const canvas = document.createElement("canvas");
  canvas.width = A4_WIDTH;
  canvas.height = A4_HEIGHT;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, A4_WIDTH, A4_HEIGHT);
  const margin = 160;
  const slotH = (A4_HEIGHT - margin * 3) / 2;
  const slotW = A4_WIDTH - margin * 2;
  const draw = async (url, top, label) => {
    ctx.strokeStyle = "#d1d5db";
    ctx.lineWidth = 4;
    ctx.strokeRect(margin, top, slotW, slotH);
    if (label) {
      ctx.fillStyle = "#374151";
      ctx.font = "600 56px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(label, A4_WIDTH / 2, top - 30);
    }
    if (!url) return;
    const img = await loadImage(url);
    const s = Math.min((slotW - 40) / img.naturalWidth, (slotH - 40) / img.naturalHeight);
    const w = img.naturalWidth * s;
    const h = img.naturalHeight * s;
    ctx.drawImage(img, margin + (slotW - w) / 2, top + (slotH - h) / 2, w, h);
  };
  await draw(frontUrl, margin, labels.front);
  await draw(backUrl, margin * 2 + slotH, labels.back);
  return canvas;
}
