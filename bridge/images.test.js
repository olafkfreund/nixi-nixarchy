import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { checkImages, scrub, MAX_IMAGE_BYTES, MAX_IMAGES } from "./images.js";

// A real 1x1 JPEG (#244).
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxgRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAgBAQAAPwD70//Z";
const jpeg = (data = JPEG) => ({ mimeType: "image/jpeg", data });
const b64 = (bytes) => Buffer.alloc(bytes).toString("base64");

test("no images is today's path", () => {
  assert.deepEqual(checkImages(undefined, false), { blocks: [] });
  assert.deepEqual(checkImages([], false), { blocks: [] });
});

test("a valid JPEG becomes one image block with the same data", () => {
  assert.deepEqual(checkImages([jpeg()], true), { blocks: [{ type: "image", mimeType: "image/jpeg", data: JPEG }] });
});

test("png and webp are allowed, in order", () => {
  const got = checkImages([{ mimeType: "image/png", data: b64(10) }, { mimeType: "image/webp", data: b64(20) }], true);
  assert.deepEqual(got.blocks.map((b) => b.mimeType), ["image/png", "image/webp"]);
});

test("each refusal has its own fixed message", () => {
  const cases = [
    [[jpeg()], false, "This agent can't see pictures."],
    [[jpeg()], undefined, "This agent can't see pictures."],
    [jpeg(), true, "Bad image entry."],
    [Array.from({ length: MAX_IMAGES + 1 }, () => jpeg()), true, "Too many images (most is 4)."],
    [[{ mimeType: "image/jpeg" }], true, "Bad image entry."],
    [[{ mimeType: 1, data: JPEG }], true, "Bad image entry."],
    [[null], true, "Bad image entry."],
    [null, true, "Bad image entry."],
    [[jpeg("AB==")], true, "Image data is not valid base64."],
    [[{ mimeType: "image/gif", data: JPEG }], true, "Unsupported image type."],
    [[jpeg("not base64!")], true, "Image data is not valid base64."],
    [[jpeg("abc")], true, "Image data is not valid base64."],
    [[jpeg("")], true, "Image data is not valid base64."],
  ];
  for (const [images, supported, error] of cases) assert.deepEqual(checkImages(images, supported), { error }, error);
});

test("1,000,000 bytes pass and 1,000,001 do not", () => {
  assert.equal(checkImages([jpeg(b64(MAX_IMAGE_BYTES))], true).blocks.length, 1);
  assert.deepEqual(checkImages([jpeg(b64(MAX_IMAGE_BYTES + 1))], true), { error: "Image too large." });
});

test("an over-long string is refused before anything is decoded", () => {
  const from = mock.method(Buffer, "from");
  try {
    assert.deepEqual(checkImages([jpeg("A".repeat(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4))], true), { error: "Image too large." });
    assert.equal(from.mock.callCount(), 0);
  } finally { from.mock.restore(); }
});

test("a refusal never echoes the sender's mimeType", () => {
  const got = checkImages([{ mimeType: "SENTINEL-abc123", data: JPEG }], true);
  assert.ok(!JSON.stringify(got).includes("SENTINEL"));
});

test("scrub blanks long base64 runs and the exact sent strings", () => {
  const run = "A".repeat(200);
  assert.equal(scrub(`x ${run} y`), "x [image data omitted] y");
  assert.equal(scrub("A".repeat(199)), "A".repeat(199));
  const small = "Q".repeat(120);
  assert.equal(scrub(`saw ${small}!`, [small]), "saw [image data omitted]!");
  assert.equal(scrub("plain", ["", null]), "plain");
  const pic = "Zm9vYmFyYmF6cXV4cXV1eA" + "B".repeat(50);
  assert.equal(scrub(`cut ${pic.slice(3, 23)}`, [pic]), "cut [image data omitted]");        // a fragment of a sent picture
  assert.equal(scrub("path /nix/store/abcdefghijklmnopqrst", [pic]), "path /nix/store/abcdefghijklmnopqrst");
});
