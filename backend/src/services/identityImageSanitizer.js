/**
 * Server-side identity image validation + sanitization before private storage.
 * - Decodes the actual image (never trusts the declared MIME type or extension).
 * - Enforces sane pixel dimensions.
 * - Applies EXIF orientation, then re-encodes JPEG WITHOUT metadata (strips GPS/location, device data).
 * Never logs image contents. No external services.
 */
const sharp = require("sharp");
const { createAppError } = require("../utils/AppError");
const { ACCOUNT_ACTIVATION_KYC_ERROR_CODES } = require("../constants/freelancerAccountActivationKyc");

const MIN_SHORT_EDGE = 240;
const MIN_LONG_EDGE = 320;
const MAX_EDGE = 12000;
const MAX_PIXELS = 60_000_000;
const OUTPUT_MAX_EDGE = 3200;

function invalid(messageAr) {
  return createAppError(messageAr, 400, {
    exposeToClient: true,
    publicCode: ACCOUNT_ACTIVATION_KYC_ERROR_CODES.INVALID_FILE_TYPE,
  });
}

async function sanitizeIdentityImage(file, side = "front") {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw invalid("ملف الهوية غير صالح.");
  }
  let meta;
  try {
    meta = await sharp(file.buffer, { limitInputPixels: MAX_PIXELS, failOn: "error" }).metadata();
  } catch {
    throw invalid("تعذر قراءة صورة الهوية. يرجى رفع صورة JPEG أو PNG أو WebP صالحة.");
  }
  if (!["jpeg", "png", "webp"].includes(String(meta.format))) {
    throw invalid("يُسمح بصور JPEG أو PNG أو WebP فقط لوثيقة الهوية.");
  }
  const w = Number(meta.width || 0);
  const h = Number(meta.height || 0);
  const shortEdge = Math.min(w, h);
  const longEdge = Math.max(w, h);
  if (shortEdge < MIN_SHORT_EDGE || longEdge < MIN_LONG_EDGE) {
    throw invalid("دقة صورة الهوية منخفضة جداً. يرجى التقاط صورة أوضح.");
  }
  if (longEdge > MAX_EDGE) {
    throw invalid("أبعاد صورة الهوية كبيرة جداً.");
  }
  // rotate() with no args applies EXIF orientation; sharp drops all metadata unless withMetadata().
  const buffer = await sharp(file.buffer, { limitInputPixels: MAX_PIXELS })
    .rotate()
    .resize({ width: OUTPUT_MAX_EDGE, height: OUTPUT_MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: false })
    .toBuffer();
  return {
    buffer,
    mimetype: "image/jpeg",
    originalname: `identity_${side === "back" ? "back" : "front"}.jpg`,
    size: buffer.length,
  };
}

module.exports = { sanitizeIdentityImage, MIN_SHORT_EDGE, MIN_LONG_EDGE, MAX_EDGE };
