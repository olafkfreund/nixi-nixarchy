// Pictures the companion sends with a prompt (#244): checked here, then passed on as ACP image blocks.
// Pure: no I/O. Error messages are fixed strings and never repeat what the sender gave.

export const MAX_IMAGE_BYTES = 1_000_000;          // the companion's CAM_MAX_BYTES
export const MAX_IMAGES = 4;
export const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_ENCODED = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;          // the shape bridge/media.js already accepts

// -> { blocks: [...] } or { error: "..." }. No images (missing or []) is today's path: { blocks: [] }.
export function checkImages(images, supported) {
  if (images === undefined || (Array.isArray(images) && images.length === 0)) return { blocks: [] };   // (null is malformed)
  if (supported !== true) return { error: "This agent can't see pictures." };
  if (!Array.isArray(images)) return { error: "Bad image entry." };
  if (images.length > MAX_IMAGES) return { error: `Too many images (most is ${MAX_IMAGES}).` };
  const blocks = [];
  for (const entry of images) {
    if (!entry || typeof entry !== "object" || typeof entry.mimeType !== "string" || typeof entry.data !== "string")
      return { error: "Bad image entry." };
    if (!IMAGE_TYPES.has(entry.mimeType)) return { error: "Unsupported image type." };
    const { data } = entry;
    if (data.length > MAX_ENCODED) return { error: "Image too large." };       // before anything is decoded
    if (data.length % 4 !== 0 || !BASE64.test(data)) return { error: "Image data is not valid base64." };
    if (Buffer.byteLength(data, "base64") > MAX_IMAGE_BYTES) return { error: "Image too large." };
    // Canonical only: "AB==" decodes as "AA==", and an echo in canonical form would miss the bridge's digest check.
    if (Buffer.from(data, "base64").toString("base64") !== data) return { error: "Image data is not valid base64." };
    blocks.push({ type: "image", mimeType: entry.mimeType, data });
  }
  return { blocks };
}

// For diagnostics and errors. `sent` is the data of recent image turns. Replaced with "[image data omitted]":
// each exact sent string; any base64 run of 16 or more characters found inside one (a picture cut off mid-line);
// and any base64 run of 200 or more characters.
export function scrub(text, sent = []) {
  const known = sent.filter((s) => typeof s === "string" && s);
  let out = String(text);
  for (const s of known) out = out.split(s).join(OMITTED);
  return out.replace(/[A-Za-z0-9+/=]{16,}/g, (run) =>
    run.length >= 200 || known.some((s) => s.includes(run)) ? OMITTED : run);
}
const OMITTED = "[image data omitted]";
