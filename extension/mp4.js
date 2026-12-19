import { mediaUrl, streamUrl } from "./media.js";

const HEADER_WINDOW = 64 * 1024;
const MAX_METADATA = 1024 * 1024;

function fourcc(view, offset) {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

function boxAt(view, offset, limit) {
  if (offset + 8 > view.byteLength) return null;
  let size = view.getUint32(offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > view.byteLength) return null;
    size = Number(view.getBigUint64(offset + 8));
    header = 16;
  }
  if (size === 0) size = limit - offset;
  if (!Number.isSafeInteger(size) || size < header || size > limit - offset) return null;
  return { type: fourcc(view, offset + 4), start: offset + header, end: offset + size };
}

function* boxes(view, start, end) {
  for (let offset = start; offset < end;) {
    const box = boxAt(view, offset, end);
    if (!box) return;
    yield box;
    offset = box.end;
  }
}

function child(view, parent, type) {
  if (!parent) return null;
  for (const box of boxes(view, parent.start, parent.end)) {
    if (box.type === type) return box;
  }
  return null;
}

function hasH264Video(view) {
  const root = { start: 0, end: view.byteLength };
  for (const track of boxes(view, root.start, root.end)) {
    if (track.type !== "trak") continue;
    const media = child(view, track, "mdia");
    const handler = child(view, media, "hdlr");
    if (!handler || handler.end - handler.start < 12 || fourcc(view, handler.start + 8) !== "vide") continue;
    const table = child(view, child(view, media, "minf"), "stbl");
    const descriptions = child(view, table, "stsd");
    if (!descriptions) continue;
    for (const entry of boxes(view, descriptions.start + 8, descriptions.end)) {
      if (entry.type === "avc1" || entry.type === "avc3") return true;
    }
  }
  return false;
}

// Untrusted player resources can be initialization segments, media fragments or error pages.
export async function inspectMp4(read, total) {
  if (!Number.isSafeInteger(total) || total < 32) return false;
  let window = new Uint8Array();
  let base = 0;
  let fileType = false;
  let video = false;
  let payload = false;
  for (let offset = 0, count = 0; offset < total && count < 48; count++) {
    if (offset + Math.min(16, total - offset) > base + window.length) {
      window = await read(offset, Math.min(HEADER_WINDOW, total - offset));
      base = offset;
    }
    const view = new DataView(window.buffer, window.byteOffset, window.byteLength);
    const box = boxAt(view, offset - base, total - base);
    if (!box) return false;
    const start = base + box.start;
    const end = base + box.end;
    if (box.type === "ftyp") fileType = end - start >= 8;
    if (box.type === "mdat") payload ||= end > start;
    if (box.type === "moov") {
      const size = end - start;
      if (size > MAX_METADATA || size < 8) return false;
      const metadata = end <= base + window.length
        ? window.subarray(start - base, end - base) : await read(start, size);
      if (metadata.length !== size) return false;
      video = hasH264Video(new DataView(metadata.buffer, metadata.byteOffset, metadata.byteLength));
    }
    if (fileType && video && payload) return true;
    offset = end;
  }
  return false;
}

async function readRange(url, offset, bytes, signal) {
  const response = await fetch(url, {
    headers: { Range: `bytes=${offset}-${offset + bytes - 1}` },
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
  const total = Number(range?.[3] ?? response.headers.get("content-length"));
  const advertised = range ? Number(range[2]) - offset + 1 : total;
  const validRange = response.status === 206
    ? range && Number(range[1]) === offset && Number(range[2]) < total
    : response.status === 200 && offset === 0;
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.body || !validRange || !Number.isSafeInteger(total) || advertised < 1 ||
      (contentType && !/^(?:video\/mp4|application\/octet-stream)(?:;|$)/i.test(contentType))) {
    await response.body?.cancel();
    throw new Error("The server didn’t return an MP4 file.");
  }
  const result = new Uint8Array(Math.min(advertised, bytes));
  const reader = response.body.getReader();
  try {
    let length = 0;
    while (length < result.length) {
      const { done, value } = await reader.read();
      if (done) throw new Error("The video response ended early.");
      const chunk = value.subarray(0, result.length - length);
      result.set(chunk, length);
      length += chunk.length;
    }
    return { result, total };
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function verifyDirectMp4(url) {
  try {
    const signal = AbortSignal.timeout(4500);
    const head = await readRange(url, 0, HEADER_WINDOW, signal);
    return await inspectMp4(async (offset, bytes) => {
      if (offset === 0) return head.result.subarray(0, bytes);
      const next = await readRange(url, offset, bytes, signal);
      return next.total === head.total ? next.result : new Uint8Array();
    }, head.total);
  } catch {
    return false;
  }
}

export async function playableVideo(item) {
  const direct = mediaUrl(item?.url);
  const playlist = streamUrl(item?.url) ?? streamUrl(item?.playlist);
  if (direct?.origin === "https://video.twimg.com" && (item.source !== "player" || await verifyDirectMp4(direct.href))) {
    return direct;
  }
  return playlist;
}
