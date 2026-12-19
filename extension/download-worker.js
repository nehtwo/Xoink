import { filename, findEmbed, isXPage, lookupEmbed, mediaUrl, openGifExport, openVideoExport, parsePost, readEmbed, startDownload, streamUrl } from "./media.js";
import { pickPlayerMedia } from "./player-media.js";
import { playableVideo } from "./mp4.js";
import { getCopyOptions } from "./copy-options.js";
import { postImageUrl, preparePost, readPublicPost } from "./post-data.js";
import { renderPostPng } from "./post-image.js";

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.action === "xoink-export-post" && sender.url === chrome.runtime.getURL("popup.html")) {
    exportPostFromPopup(message).then(respond, error => respond({ error: error.message }));
    return true;
  }
  if (sender.frameId !== 0 || !isXPage(sender.url) || !sender.tab) return;

  if (message?.action === "xoink-copy-post-png") {
    copyPostImage(message.post).then(respond, error => respond({ error: error.message }));
    return true;
  }
  if (message?.action === "xoink-post-download") {
    downloadFromPostMenu(message.post, message.format).then(respond, error => respond({ error: error.message }));
    return true;
  }
});

const stillImageFormats = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif"]);

function originalImage(raw) {
  const href = postImageUrl(raw);
  if (!href) return null;
  const url = new URL(href);
  if (!url.pathname.startsWith("/media/")) return null;
  url.pathname = url.pathname.replace(/:(?:thumb|small|medium|large|orig)$/i, "");
  const format = (url.searchParams.get("format") ?? url.pathname.split(".").at(-1)).toLowerCase();
  if (!stillImageFormats.has(format)) return null;
  url.searchParams.set("name", "orig");
  return { url: url.href, extension: format === "jpeg" ? "jpg" : format };
}

async function downloadFromPostMenu(snapshot, format) {
  if (!snapshot || typeof snapshot !== "object" || !["image", "mp4", "mp3", "png", "gif", "media-gif", "trim-gif"].includes(format)) {
    throw new Error("Choose a download from a post on X.");
  }
  const id = parsePost(snapshot.url)?.id;
  const name = id ? `x-post-${id}` : "x-post";
  if (format === "png") {
    const { png } = await copyPostImage(snapshot);
    await startDownload(`data:image/png;base64,${png}`, `${name}.png`);
    return { status: "Tweet PNG sent to Chrome downloads." };
  }
  if (format === "gif") {
    await openPostAnimation(snapshot, undefined, { allowStill: true, trim: true });
    return { status: "Tweet GIF export opened." };
  }
  if (format === "image") {
    const images = new Map();
    for (const post of [snapshot, snapshot.quote]) {
      for (const attachment of Array.isArray(post?.media) ? post.media.slice(0, 4) : []) {
        if (attachment?.kind !== "photo") continue;
        const image = originalImage(attachment.url);
        if (image) images.set(image.url, image);
      }
    }
    if (!images.size) throw new Error("There are no downloadable photos in this post.");
    for (const [index, image] of [...images.values()].entries()) {
      await startDownload(image.url, `${name}-image-${index + 1}.${image.extension}`);
    }
    return { status: images.size === 1 ? "Image sent to Chrome downloads." : `${images.size} images sent to Chrome downloads.` };
  }

  const audioOnly = format === "mp3";
  const gifOnly = format === "media-gif";
  const trimGif = format === "trim-gif";
  const kind = audioOnly || trimGif ? "video" : gifOnly ? "gif" : undefined;
  const rawMedia = scope => scope && { media: (Array.isArray(scope.media) ? scope.media : []).slice(0, 4)
    .map(item => ({ kind: item?.kind, url: postImageUrl(item?.url) })) };
  const [main, quote] = await Promise.all([
    resolvePostClips(snapshot, rawMedia(snapshot), "main", undefined, kind),
    resolvePostClips(snapshot.quote, rawMedia(snapshot.quote), "quote", undefined, kind),
  ]);
  if (gifOnly) {
    const urls = new Set([...main, ...quote].map(([, source]) => source));
    for (const scope of [snapshot, snapshot.quote]) {
      for (const item of Array.isArray(scope?.media) ? scope.media.slice(0, 4) : []) {
        const url = mediaUrl(item?.url);
        if (url?.pathname.toLowerCase().endsWith(".gif")) urls.add(url.href);
      }
    }
    if (!urls.size) throw new Error("This post has no downloadable GIF attachment.");
    for (const [index, source] of [...urls].entries()) {
      if (new URL(source).pathname.toLowerCase().endsWith(".gif")) {
        await startDownload(source, id ? filename(id, index + 1, "gif", "gif") : `x-gif-${index + 1}.gif`);
      } else {
        await openGifExport(source, id, index + 1);
      }
    }
    return { status: "GIF download started." };
  }
  const urls = [...new Set([...main, ...quote].map(([, source]) => source))];
  if (trimGif) {
    if (!urls.length) throw new Error("This post has no playable video to convert.");
    for (const [index, source] of urls.entries()) await openGifExport(source, id, index + 1, { trim: true });
    return { status: "GIF editor opened." };
  }
  if (!urls.length) throw new Error(audioOnly ? "This post has no video to extract audio from." : "This post has no downloadable MP4.");
  if (audioOnly) {
    await openConverterJob("audio", { urls, name });
    return { status: "MP3 export opened." };
  }
  let preparing = false;
  for (const [index, url] of urls.entries()) {
    if (streamUrl(url)) {
      await openVideoExport(url, id, index + 1);
      preparing = true;
    } else {
      await startDownload(url, `${name}-media-${index + 1}.mp4`);
    }
  }
  if (preparing) return { status: "MP4 export opened." };
  return { status: urls.length === 1 ? "MP4 sent to Chrome downloads." : `${urls.length} MP4 files sent to Chrome downloads.` };
}

async function exportPostFromPopup({ url, snapshot, destination }) {
  const requested = parsePost(url);
  if (!requested || !["copy", "download"].includes(destination)) throw new Error("Open an X post or paste its link first.");
  let available = snapshot && parsePost(snapshot.url)?.id === requested.id && (snapshot.name || snapshot.handle)
    ? snapshot : null;
  let embed;
  if (!available) {
    const { data } = await lookupEmbed(requested.id);
    available = readPublicPost(data, requested);
    if (!available) throw new Error("Couldn’t read this post. Open it on X and click Xoink there.");
    embed = readEmbed(data, requested.id);
  }
  const animated = [available, available.quote].some(post => post?.media?.some(item => item.kind !== "photo"));
  if (animated) return openPostAnimation(available, embed);
  const { png } = await copyPostImage(available);
  if (destination === "download") {
    await startDownload(`data:image/png;base64,${png}`, `x-post-${requested.id}.png`);
    return { downloaded: true };
  }
  return { png };
}

async function resolvePostClips(snapshot, post, prefix, knownEmbed, kind) {
  if (!post) return [];
  const indexes = post.media.flatMap((item, index) => ["video", "gif"].includes(item.kind) ? [index] : []);
  if (!indexes.length) return [];
  const entries = indexes.map((index, order) => ({ index, order }))
    .filter(({ index }) => !kind || post.media[index].kind === kind);
  if (!entries.length) return [];
  const requested = parsePost(snapshot.url);
  const embed = knownEmbed ?? (requested ? await findEmbed(requested.id) : { state: "unavailable", items: [] });
  return Promise.all(entries.map(async ({ index, order }) => {
    const raw = snapshot.media[index] ?? {};
    if (raw.config?.blocked === true) throw new Error("This video is unavailable for export.");
    const sources = (Array.isArray(raw.sources) ? raw.sources : []).slice(0, 4);
    const match = pickPlayerMedia(embed, {
      player: { poster: post.media[index].url, urls: sources, config: raw.config },
      resources: (Array.isArray(snapshot.resources) ? snapshot.resources : []).slice(0, 128),
      onlyPlayer: indexes.length === 1,
    })?.item;
    const item = match ?? (embed.items.length === indexes.length && !embed.excluded?.size ? embed.items[order] : null);
    const url = mediaUrl(item?.url);
    if (url && kind === "gif" && item.format === "gif") return [`${prefix}:${index}`, url.href];
    const playable = await playableVideo(item);
    if (!playable) {
      throw new Error("X didn’t expose a usable video source. Open the original post on X and try again.");
    }
    return [`${prefix}:${index}`, playable.href];
  }));
}

async function openPostAnimation(snapshot, embed, { allowStill = false, trim = false } = {}) {
  const [post, options] = await Promise.all([preparePost(snapshot), getCopyOptions()]);
  const [main, quote] = await Promise.all([
    resolvePostClips(snapshot, post, "main", embed),
    resolvePostClips(snapshot.quote, post.quote, "quote"),
  ]);
  const clips = [...main, ...quote];
  if (!clips.length && !allowStill) throw new Error("There’s no animation in this post.");
  const id = parsePost(snapshot.url)?.id;
  await openConverterJob("post", { post, options, clips, id, trim: trim && clips.length > 0 });
  return { opened: true };
}

async function openConverterJob(kind, job) {
  const jobKey = `xoink-${kind}-export-${crypto.randomUUID()}`;
  await chrome.storage.session.set({ [jobKey]: job });
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL(`convert.html#${kind}Job=${jobKey}`) });
  } catch (error) {
    await chrome.storage.session.remove(jobKey);
    throw error;
  }
}

async function copyPostImage(snapshot) {
  const [post, options] = await Promise.all([preparePost(snapshot), getCopyOptions()]);
  const blob = await renderPostPng(post, options);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length > 18 * 1024 * 1024) throw new Error("This post image is too large for the clipboard.");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return { png: btoa(binary) };
}
