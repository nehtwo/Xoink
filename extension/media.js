const POST_ORIGINS = new Set([
  "https://x.com", "https://www.x.com", "https://mobile.x.com",
  "https://twitter.com", "https://www.twitter.com", "https://mobile.twitter.com",
]);
const POST_ID = /^[1-9][0-9]{0,19}$/;
const VIDEO_ORIGIN = "https://video.twimg.com";
const IMAGE_ORIGIN = "https://pbs.twimg.com";
const MEDIA_ORIGINS = new Set([VIDEO_ORIGIN, IMAGE_ORIGIN]);
const IMAGE_ORIGINS = new Set([IMAGE_ORIGIN]);

function trustedUrl(raw, origins) {
  if (typeof raw !== "string" || raw.length > 4096) return null;
  try {
    const url = new URL(raw);
    return origins.has(url.origin) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function isXPage(raw) {
  return Boolean(trustedUrl(raw, POST_ORIGINS));
}

export function parsePost(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  const url = trustedUrl(/^(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(value)
    ? `https://${value}` : value, POST_ORIGINS);
  const match = url?.pathname.match(/^\/(i\/web|[\w]{1,15})\/status\/([1-9][0-9]{0,19})(?:\/(?:video|photo)\/[1-4])?\/?$/);
  if (!match) return null;
  const [, author, id] = match;
  return { id, url: `https://x.com/${author}/status/${id}` };
}

export function mediaUrl(raw) {
  const url = trustedUrl(raw, MEDIA_ORIGINS);
  if (!url) return null;
  if (url.origin === VIDEO_ORIGIN && /^\/(?:tweet_video|ext_tw_video|amplify_video)\/[\w/-]+\.mp4$/i.test(url.pathname)) {
    url.hash = "";
    return url;
  }
  if (url.origin === IMAGE_ORIGIN && /^\/media\/[\w-]+\.gif$/i.test(url.pathname)) {
    url.hash = "";
    return url;
  }
  return null;
}

export function streamUrl(raw) {
  const url = trustedUrl(raw, MEDIA_ORIGINS);
  if (url?.origin !== VIDEO_ORIGIN ||
      !/^\/(?:ext_tw_video|amplify_video)\/\d+\/[\w./-]+\.m3u8$/i.test(url.pathname)) return null;
  url.hash = "";
  return url;
}

function posterUrl(raw) {
  const url = trustedUrl(raw, IMAGE_ORIGINS);
  return url && /^\/(?:tweet_video_thumb|ext_tw_video_thumb|amplify_video_thumb|media)\//.test(url.pathname)
    ? url : null;
}

export function mediaKey(url) {
  return url.pathname.match(/^\/(ext_tw_video|amplify_video)\/(\d+)\//)?.slice(1).join("/")
    ?? url.pathname;
}

function bestPlaylist(variants) {
  let best;
  for (const variant of variants ?? []) {
    const url = streamUrl(variant?.url ?? variant?.src);
    if (url && (!best || url.pathname.split("/").length < best.pathname.split("/").length)) best = url;
  }
  return best;
}

export function matchingPosterMedia(raw) {
  const path = posterUrl(raw)?.pathname;
  if (!path) return null;
  const gif = path.match(/^\/tweet_video_thumb\/([\w-]+)(?:\.(?:jpe?g|png|webp))?$/i);
  if (gif) {
    const gifPath = `/tweet_video/${gif[1]}.mp4`;
    return { key: gifPath, direct: VIDEO_ORIGIN + gifPath };
  }
  const video = path.match(/^\/(ext_tw_video|amplify_video)_thumb\/(\d+)\//);
  return video ? { key: `${video[1]}/${video[2]}` } : null;
}

function bestVariant(variants) {
  if (!Array.isArray(variants)) return null;
  let best = null;
  let bestRate = -1;
  let bestPixels = -1;
  for (const variant of variants.slice(0, 32)) {
    const url = mediaUrl(variant?.url ?? variant?.src);
    if (!url || (variant.content_type && !["video/mp4", "image/gif"].includes(variant.content_type))) continue;
    const [, width, height] = url.pathname.match(/\/(\d{2,5})x(\d{2,5})\//) ?? [];
    const pixels = width * height || 0;
    const bitrate = variant.bitrate ?? variant.bit_rate;
    const rate = Number.isFinite(bitrate) ? bitrate : 0;
    if (rate < bestRate || (rate === bestRate && pixels <= bestPixels)) continue;
    best = url;
    bestRate = rate;
    bestPixels = pixels;
  }
  return best;
}

function makeItem(url, gif, poster, source, playlist) {
  const format = url.pathname.toLowerCase().split(".").at(-1);
  const dimensions = url.pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
  return {
    url: url.href,
    key: mediaKey(url),
    source,
    kind: gif || format === "gif" || url.pathname.startsWith("/tweet_video/") ? "gif" : "video",
    format,
    poster: posterUrl(poster)?.href ?? "",
    height: dimensions ? Number(dimensions[2]) : 0,
    ...(playlist && format === "mp4" ? { playlist: playlist.href } : {}),
  };
}

export function readEmbed(data, id) {
  if (!data || String(data.id_str ?? data.id) !== id || data.__typename === "TweetTombstone") {
    return { state: "unavailable", items: [] };
  }
  const entries = [data.mediaDetails, data.extended_entities?.media, data.video ? [data.video] : []];
  const byKey = new Map();
  const excluded = new Set();
  let streamOnly = false;
  for (const list of entries) {
    if (!Array.isArray(list)) continue;
    for (const entry of list.slice(0, 16)) {
      if (!entry || entry.type === "photo") continue;
      const variants = entry.video_info?.variants ?? entry.variants;
      const best = bestVariant(variants);
      const playlist = bestPlaylist(Array.isArray(variants) ? variants.slice(0, 32) : []);
      const poster = entry.media_url_https ?? entry.poster;
      if (entry.allow_download === false || entry.allowDownload === false) {
        const key = best || playlist ? mediaKey(best ?? playlist) : matchingPosterMedia(poster)?.key;
        if (key) excluded.add(key);
        continue;
      }
      if (!best) {
        streamOnly ||= Boolean(playlist);
        if (!playlist) continue;
      }
      const item = makeItem(best ?? playlist, entry.type === "animated_gif", poster, "embed", playlist);
      if (!byKey.has(item.key)) byKey.set(item.key, item);
    }
  }
  return {
    state: streamOnly ? "stream" : "ready",
    items: [...byKey.values()].filter(item => !excluded.has(item.key)),
    excluded,
  };
}

export function readPageMedia(snapshot) {
  const byKey = new Map();
  for (const player of snapshot?.players ?? []) {
    const match = matchingPosterMedia(player.poster);
    if (player.config?.blocked === true) continue;
    const variants = player.urls.map(url => ({ url }));
    if (match) {
      const configVariants = Array.isArray(player.config?.variants) ? player.config.variants.slice(0, 24) : [];
      for (const variant of configVariants) {
        const url = mediaUrl(variant?.url) ?? streamUrl(variant?.url);
        if (url && mediaKey(url) === match.key) variants.push({ url: url.href, bitrate: variant.bitrate });
      }
      if (match.direct) variants.push({ url: match.direct });
      for (const name of snapshot.resources ?? []) {
        const resource = mediaUrl(name) ?? streamUrl(name);
        if (resource && mediaKey(resource) === match.key) variants.push({ url: resource.href });
      }
    }
    const best = bestVariant(variants);
    const playlist = bestPlaylist(variants);
    if (best || playlist) {
      const item = makeItem(best ?? playlist, Boolean(match?.direct), player.poster, "player", playlist);
      byKey.set(item.key, item);
    }
  }
  return [...byKey.values()];
}

export function mergeMedia({ items: embed, excluded }, page) {
  const fromPage = new Map(page.filter(item => !excluded?.has(item.key)).map(item => [item.key, item]));
  const preferred = [];
  for (const item of embed) {
    const matching = fromPage.get(item.key);
    const playlist = item.playlist || matching?.playlist || (matching?.format === "m3u8" ? matching.url : "");
    preferred.push({ ...item, poster: item.poster || matching?.poster || "", ...(playlist && { playlist }) });
    fromPage.delete(item.key);
  }
  return [...preferred, ...fromPage.values()];
}

export function embedUrl(id) {
  if (!POST_ID.test(id)) throw new TypeError("Invalid post ID");
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/[0.]/g, "");
  return `https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`;
}

export async function readBytes(response, limit, errorMessage) {
  if (!response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error(errorMessage);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return chunks;
      total += value.length;
      if (total > limit) {
        await reader.cancel();
        throw new Error(errorMessage);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function lookupEmbed(id, signal) {
  try {
    const timeout = AbortSignal.timeout(6500);
    const response = await fetch(embedUrl(id), {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 429) return { state: "busy" };
    if (response.status === 404) return { state: "unavailable" };
    if (!response.ok) return { state: "network" };
    const chunks = await readBytes(response, 1024 * 1024, "X returned too much post data.");
    const json = await new Blob(chunks).text();
    return { state: "ready", data: JSON.parse(json) };
  } catch {
    return { state: "network" };
  }
}

export async function findEmbed(id, signal) {
  const { state, data } = await lookupEmbed(id, signal);
  return state === "ready" ? readEmbed(data, id) : { state, items: [] };
}
export function filename(id, index, kind, extension) {
  if (!POST_ID.test(id) || !Number.isInteger(index) || index < 1 || index > 32
      || !["gif", "video"].includes(kind) || !["gif", "mp4"].includes(extension)) {
    throw new TypeError("Invalid download filename");
  }
  return `x-${id}-${kind}-${index}.${extension}`;
}

export function startDownload(url, name) {
  return chrome.downloads.download({ url, filename: name, conflictAction: "uniquify" });
}

export function openGifExport(source, id, index, { trim = false } = {}) {
  const url = new URL(chrome.runtime.getURL("convert.html"));
  if (trim) url.searchParams.set("trim", "");
  url.hash = new URLSearchParams({ source, id: id ?? "", index: String(index) }).toString();
  return chrome.tabs.create({ url: url.href });
}

export function openVideoExport(source, id, index) {
  const url = new URL(chrome.runtime.getURL("convert.html"));
  url.searchParams.set("video", "");
  url.hash = new URLSearchParams({ source, id: id ?? "", index: String(index) }).toString();
  return chrome.tabs.create({ url: url.href });
}
