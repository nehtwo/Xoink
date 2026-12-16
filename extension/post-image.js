import { readBytes } from "./media.js";
import { copyDefaults, gifExportQuality, normalizePercent } from "./copy-options.js";
import "./wordmark.js";

const wordmark = globalThis.xoinkWordmark;
const WIDTH = 640;
const CONTENT = WIDTH - 52;
const EDGE_PIXEL = 4;
const SIDE_EDGE = 20;
const END_EDGE = 32;
const BODY_FONT = '"Segoe UI", Arial, sans-serif';
const schemes = {
  dark: { page: "#000000", ink: "#F2F2F2", muted: "#A0A6AE", line: "#353A3E", mark: "#656A70" },
  dim: { page: "#15202B", ink: "#F2F2F2", muted: "#B1BBC5", line: "#465565", mark: "#748493" },
  light: { page: "#FFFFFF", ink: "#0F1419", muted: "#536471", line: "#CFD9DE", mark: "#737B83" },
};
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function wrappedText(ctx, text, maxWidth) {
  if (!text) return [];
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const match of paragraph.matchAll(/\S+|[^\S\n]+/gu)) {
      const part = match[0];
      if (ctx.measureText(line + part).width <= maxWidth) {
        line += part;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = "";
      if (!part.trim()) continue;
      if (ctx.measureText(part).width <= maxWidth) {
        line = part;
        continue;
      }
      for (const { segment } of segmenter.segment(part)) {
        if (line && ctx.measureText(line + segment).width > maxWidth) {
          lines.push(line);
          line = "";
        }
        line += segment;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

async function loadImage(url) {
  if (!url) return null;
  try {
    const response = await fetch(url, {
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(6500),
    });
    const type = response.headers.get("content-type")?.split(";")[0] ?? "";
    if (!response.ok || !["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"].includes(type)) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readBytes(response, 10 * 1024 * 1024, "Post image is too large.");
    return await createImageBitmap(new Blob(bytes, { type }));
  } catch {
    return null;
  }
}

async function loadPost(post, bitmaps, clips, prefix = "main") {
  const trackedImage = async url => {
    const bitmap = await loadImage(url);
    if (bitmap) bitmaps.push(bitmap);
    return bitmap;
  };
  const [avatar, attachments, quote] = await Promise.all([
    trackedImage(post.avatar),
    Promise.all(post.media.map(async (item, index) => {
      const video = clips.get(`${prefix}:${index}`);
      return { ...item, video, bitmap: video ?? await trackedImage(item.url) };
    })),
    post.quote ? loadPost(post.quote, bitmaps, clips, "quote") : null,
  ]);
  return { ...post, avatar, attachments, quote };
}

function textLine(ctx, text, x, y, color, size, weight = 400) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${BODY_FONT}`;
  ctx.fillText(text, x, y);
}

function planPost(ctx, post, width, quoted = false) {
  ctx.font = `${quoted ? 17 : 19}px ${BODY_FONT}`;
  const lines = wrappedText(ctx, post.text, width);
  const lineHeight = quoted ? 24 : 27;
  const tiles = [];
  const count = post.attachments.length;
  const columns = count === 1 ? 1 : 2;
  const gap = 8;
  const cell = Math.floor((width - (columns - 1) * gap) / columns);
  let galleryHeight = 0;
  for (let index = 0; index < count; index += columns) {
    let rowHeight = 0;
    for (const [column, item] of post.attachments.slice(index, index + columns).entries()) {
      const image = item.bitmap;
      const imageWidth = item.video?.videoWidth ?? image.width;
      const imageHeight = item.video?.videoHeight ?? image.height;
      const limit = columns === 1 && imageHeight > imageWidth * 1.2 ? Math.floor(cell * 0.72) : cell;
      const scale = Math.min(limit / imageWidth, (columns === 1 ? 870 : 390) / imageHeight);
      const tile = { ...item, x: column * (cell + gap), y: galleryHeight,
        width: Math.max(1, Math.round(imageWidth * scale)), height: Math.max(1, Math.round(imageHeight * scale)) };
      rowHeight = Math.max(rowHeight, tile.height);
      tiles.push(tile);
    }
    galleryHeight += rowHeight + gap;
  }
  if (galleryHeight) galleryHeight -= gap;
  const quote = post.quote ? planPost(ctx, post.quote, width - 28, true) : null;
  const headerHeight = quoted ? 43 : 55;
  const bodyHeight = lines.length * lineHeight;
  const galleryY = headerHeight + bodyHeight + (lines.length && galleryHeight ? 9 : 0);
  const quoteY = galleryY + galleryHeight + (quote ? 14 : 0);
  return { post, width, quoted, lines, lineHeight, tiles, galleryY, quoteY, quote,
    height: quoteY + (quote ? quote.height + 28 : 0), headerHeight };
}

function drawPost(ctx, layout, x, y, colors, regions, scale) {
  const { post, width, quoted } = layout;
  const avatarSize = quoted ? 32 : 44;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + avatarSize / 2, y + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = colors.line;
  ctx.fillRect(x, y, avatarSize, avatarSize);
  if (post.avatar) ctx.drawImage(post.avatar, x, y, avatarSize, avatarSize);
  ctx.restore();

  const identityX = x + avatarSize + 11;
  const identityWidth = width - avatarSize - 11;
  ctx.font = `700 ${quoted ? 16 : 18}px ${BODY_FONT}`;
  const name = wrappedText(ctx, post.name, identityWidth - 22)[0] ?? "";
  textLine(ctx, name, identityX, y + (quoted ? 13 : 17), colors.ink, quoted ? 16 : 18, 700);
  if (post.verified) {
    const offset = identityX + ctx.measureText(name).width + 6;
    const lineY = y + (quoted ? 2 : 6);
    ctx.fillStyle = "#1D9BF0";
    ctx.fillRect(offset, lineY, 12, 12);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(offset + 3, lineY + 6, 2, 2);
    ctx.fillRect(offset + 5, lineY + 5, 2, 2);
    ctx.fillRect(offset + 7, lineY + 3, 2, 2);
  }
  textLine(ctx, [post.handle, post.date].filter(Boolean).join("  ·  "), identityX, y + (quoted ? 29 : 38), colors.muted, quoted ? 13 : 14);

  ctx.font = `${quoted ? 17 : 19}px ${BODY_FONT}`;
  ctx.fillStyle = colors.ink;
  if (post.rtl) {
    ctx.direction = "rtl";
    ctx.textAlign = "right";
  }
  const baseline = y + layout.headerHeight + (quoted ? 16 : 18);
  layout.lines.forEach((line, index) => ctx.fillText(line, post.rtl ? x + width : x, baseline + index * layout.lineHeight));
  ctx.direction = "ltr";
  ctx.textAlign = "left";

  for (const tile of layout.tiles) {
    const tileX = x + tile.x;
    const tileY = y + layout.galleryY + tile.y;
    if (tile.video) {
      const x = Math.round(tileX * scale);
      const y = Math.round(tileY * scale);
      const width = Math.max(1, Math.round((tileX + tile.width) * scale) - x);
      const height = Math.max(1, Math.round((tileY + tile.height) * scale) - y);
      regions.push({ video: tile.video, x, y, width, height });
      ctx.save();
      ctx.resetTransform();
      ctx.drawImage(tile.video, x, y, width, height);
      ctx.restore();
      continue;
    }
    ctx.drawImage(tile.bitmap, tileX, tileY, tile.width, tile.height);
    if (tile.kind !== "photo") {
      const label = tile.kind === "gif" ? "GIF PREVIEW" : "VIDEO PREVIEW";
      ctx.font = `700 11px ${BODY_FONT}`;
      const badgeWidth = Math.ceil(ctx.measureText(label).width) + 12;
      if (tile.width > badgeWidth + 12 && tile.height > 25) {
        ctx.fillStyle = colors.page;
        ctx.fillRect(tileX + 6, tileY + 6, badgeWidth, 18);
        textLine(ctx, label, tileX + 12, tileY + 19, colors.ink, 11, 700);
      }
    }
  }

  if (layout.quote) {
    const quoteTop = y + layout.quoteY;
    ctx.fillStyle = colors.line;
    ctx.fillRect(x, quoteTop, width, layout.quote.height + 28);
    ctx.fillStyle = colors.page;
    ctx.fillRect(x + 1, quoteTop + 1, width - 2, layout.quote.height + 26);
    drawPost(ctx, layout.quote, x + 14, quoteTop + 14, colors, regions, scale);
  }
}

function edgeNoise(x, y) {
  const seed = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca6b);
  return (Math.imul(seed ^ (seed >>> 16), 0x7feb352d) >>> 0) / 0x100000000;
}

function drawEdge(ctx, width, height, color, edgeX, edgeY) {
  const columns = width / EDGE_PIXEL;
  const rows = height / EDGE_PIXEL;
  const sideBands = edgeX / EDGE_PIXEL;
  const endBands = edgeY / EDGE_PIXEL;
  ctx.fillStyle = color;
  function pixel(x, y) {
    const sideDepth = Math.min(x, columns - x - 1) / sideBands;
    const endDepth = Math.min(y, rows - y - 1) / endBands;
    const atSide = sideDepth < endDepth;
    const along = atSide ? y : x;
    const side = atSide ? (x < columns / 2 ? 2 : 3) : (y < rows / 2 ? 0 : 1);
    const position = along / 7;
    const group = Math.floor(position);
    const mix = position - group;
    const drift = (edgeNoise(group, side) * (1 - mix) + edgeNoise(group + 1, side) * mix - 0.5) * (atSide ? 0.10 : 0.17);
    const depth = Math.max(0, Math.min(1, Math.min(sideDepth, endDepth) + drift));
    const density = depth * depth * (3 - 2 * depth);
    if (edgeNoise(x, y) < density) ctx.fillRect(x * EDGE_PIXEL, y * EDGE_PIXEL, EDGE_PIXEL, EDGE_PIXEL);
  }
  for (let y = 1; y < endBands; y++) {
    for (let x = 1; x < columns - 1; x++) {
      pixel(x, y);
      pixel(x, rows - y - 1);
    }
  }
  for (let x = 1; x < sideBands; x++) {
    for (let y = endBands; y < rows - endBands; y++) {
      pixel(x, y);
      pixel(columns - x - 1, y);
    }
  }
}

function drawMark(ctx, right, y, colors) {
  const left = right - wordmark[0].length;
  ctx.fillStyle = colors.mark;
  wordmark.forEach((row, rowIndex) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "#") ctx.fillRect(left + x, y + rowIndex, 1, 1);
    }
  });
}

export async function createPostCanvas(post, options, clips = new Map(), gifOutput = false) {
  const bitmaps = [];
  try {
    const loaded = await loadPost(post, bitmaps, clips);
    const attachments = [...loaded.attachments, ...(loaded.quote?.attachments ?? [])];
    if (attachments.some(item => !item.bitmap)) throw new Error("A media preview is unavailable. Let the post load and try again.");
    const ctx = new OffscreenCanvas(1, 1).getContext("2d");
    const layout = planPost(ctx, loaded, CONTENT);
    const amount = gifOutput ? copyDefaults.postDitherAmount : normalizePercent(options.postDitherAmount, copyDefaults.postDitherAmount);
    const strength = options.postBorder ? amount / copyDefaults.postDitherAmount : 0;
    const edgeX = strength ? Math.max(2, Math.round(SIDE_EDGE * strength / EDGE_PIXEL)) * EDGE_PIXEL : 0;
    const edgeY = strength ? Math.max(2, Math.round(END_EDGE * strength / EDGE_PIXEL)) * EDGE_PIXEL : 0;
    const markWidth = wordmark[0].length;
    const rightGap = layout.tiles.length === 1 ? CONTENT - layout.tiles[0].width : 0;
    const besideMedia = options.postWatermark && !layout.quote && rightGap >= markWidth + 17 &&
      layout.tiles[0].height > wordmark.length;
    const footerMark = options.postWatermark && !besideMedia;
    ctx.font = `13px ${BODY_FONT}`;
    const metrics = wrappedText(ctx, post.metrics.join("     "), CONTENT - (footerMark ? markWidth + 18 : 0));
    const footerHeight = Math.max(metrics.length * 20, footerMark ? wordmark.length : 0);
    const width = WIDTH + edgeX * 2;
    const rowSize = edgeY ? EDGE_PIXEL : 2;
    const height = Math.ceil((layout.height + 52 + edgeY * 2 + (footerHeight ? 13 + footerHeight : 0)) / rowSize) * rowSize;
    if (height > 16000) throw new Error("This post is too tall to copy into one image.");
    const scale = gifOutput
      ? Math.min(gifExportQuality(options.gifQuality).postScale, 1600 / height, Math.sqrt(1_197_000 / (width * height)))
      : Math.max(1, Math.min(2, Math.floor(16000 / height), Math.floor(Math.sqrt(12e6 / (width * height)))));
    if (scale < 0.5) throw new Error("This post is too tall for an animated GIF.");
    const canvasHeight = Math.ceil(height * scale);
    const canvas = new OffscreenCanvas(Math.ceil(width * scale), gifOutput ? Math.min(1600, canvasHeight) : canvasHeight);
    const out = canvas.getContext("2d", { willReadFrequently: clips.size > 0 });
    out.scale(scale, scale);
    const scheme = schemes[post.mode];
    const colors = { ...scheme, page: post.background ?? scheme.page };
    if (edgeY) drawEdge(out, width, height, colors.page, edgeX, edgeY);
    out.fillStyle = colors.page;
    out.fillRect(edgeX, edgeY, WIDTH, height - edgeY * 2);
    const insetX = edgeX + 26;
    const insetY = edgeY + 26;
    const regions = [];
    drawPost(out, layout, insetX, insetY, colors, regions, scale);
    const footerY = insetY + layout.height + 13;
    metrics.forEach((line, index) => textLine(out, line, insetX, footerY + 17 + index * 20, colors.muted, 13));
    if (besideMedia) drawMark(out, insetX + CONTENT, insetY + layout.galleryY + layout.tiles[0].height - wordmark.length, colors);
    if (footerMark) drawMark(out, insetX + CONTENT, footerY, colors);
    return { canvas, out, regions, background: colors.page };
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
}

export async function renderPostPng(post, options) {
  const { canvas } = await createPostCanvas(post, options);
  return canvas.convertToBlob({ type: "image/png" });
}
