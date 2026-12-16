import { GifEncoder } from "./gif.js";
import { mediaUrl, readBytes } from "./media.js";
import { createPostCanvas } from "./post-image.js";
import { gifExportQuality } from "./copy-options.js";

const MAX_PREVIEW_SECONDS = 12;

function clearVideo(video) {
  video.removeAttribute("src");
  video.load();
}

async function prepareVideo(rawUrl, signal, waitForVideo) {
  const url = mediaUrl(rawUrl);
  if (!url || url.origin !== "https://video.twimg.com") throw new Error("This video source is unavailable.");
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.muted = true;
  let blobUrl;
  try {
    try {
      const remoteSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
      await waitForVideo(video, "loadeddata", remoteSignal, () => { video.src = url.href; });
    } catch {
      signal.throwIfAborted();
      clearVideo(video);
      const response = await fetch(url.href, { credentials: "omit", redirect: "error", signal, referrerPolicy: "no-referrer" });
      if (!response.ok) throw new Error("X didn’t return a playable video for this post.");
      const bytes = await readBytes(response, 30 * 1024 * 1024, "That video is too large for the local GIF fallback.");
      blobUrl = URL.createObjectURL(new Blob(bytes, { type: "video/mp4" }));
      video.removeAttribute("crossorigin");
      await waitForVideo(video, "loadeddata", signal, () => { video.src = blobUrl; });
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
      throw new Error("Chrome couldn’t read the video for this post.");
    }
    return { video, close() { clearVideo(video); if (blobUrl) URL.revokeObjectURL(blobUrl); } };
  } catch (error) {
    clearVideo(video);
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    throw error;
  }
}

function frameBounds(regions) {
  const x = Math.min(...regions.map(region => region.x));
  const y = Math.min(...regions.map(region => region.y));
  const right = Math.max(...regions.map(region => region.x + region.width));
  const bottom = Math.max(...regions.map(region => region.y + region.height));
  return { x, y, width: right - x, height: bottom - y };
}

function motionMask(regions, bounds) {
  if (regions.length === 1) return null;
  const mask = new Uint8Array(bounds.width * bounds.height);
  for (const region of regions) {
    for (let row = 0; row < region.height; row++) {
      const start = (region.y - bounds.y + row) * bounds.width + region.x - bounds.x;
      mask.fill(1, start, start + region.width);
    }
  }
  return mask;
}

function waitUntil(target, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const canceled = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", canceled);
      resolve();
    }, Math.max(0, target - performance.now()));
    signal.addEventListener("abort", canceled, { once: true });
  });
}

export async function renderPostGif(job, signal, waitForVideo, onProgress) {
  const results = await Promise.allSettled(job.clips.map(async ([key, url]) => [key, await prepareVideo(url, signal, waitForVideo)]));
  try {
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
    const clips = new Map(results.map(({ value: [key, source] }) => [key, source.video]));
    const { canvas, out, regions, background } = await createPostCanvas(job.post, job.options, clips, true);
    const quality = gifExportQuality(job.options.gifQuality);
    const encoder = new GifEncoder(canvas.width, canvas.height, {
      adaptive: true, transparent: job.options.postBorder || regions.length > 1, background, colorLimit: quality.colors, dither: true,
    });
    const initial = out.getImageData(0, 0, canvas.width, canvas.height);
    if (!job.clips.length) {
      encoder.addFrame(initial.data, 10);
      onProgress(1, 1);
      return { gif: encoder.finish(), shortPreview: false };
    }
    if (!regions.length) throw new Error("There’s no playable video in this post.");
    const bounds = frameBounds(regions);
    const mask = motionMask(regions, bounds);
    out.resetTransform();
    const seconds = Math.max(...[...clips.values()].map(video => video.duration));
    const duration = Math.max(2, Math.round(Math.min(MAX_PREVIEW_SECONDS, seconds) * 100));
    const frameDelay = quality.postFrameDelay;
    encoder.addFrame(initial.data, Math.max(2, Math.min(frameDelay, duration)));
    onProgress(Math.min(frameDelay, duration), duration);
    // Sampling actual playback also works for MP4s that Chrome can play but cannot seek accurately.
    await Promise.all([...clips.values()].map(video => video.play()));
    const start = performance.now();
    for (let elapsed = frameDelay; elapsed < duration; elapsed += frameDelay) {
      await waitUntil(start + elapsed * 10, signal);
      for (const { video, x, y, width, height } of regions) out.drawImage(video, x, y, width, height);
      const frame = out.getImageData(bounds.x, bounds.y, bounds.width, bounds.height);
      if (mask) {
        for (let index = 0; index < mask.length; index++) {
          if (!mask[index]) frame.data[index * 4 + 3] = 0;
        }
      }
      const delay = Math.max(2, Math.min(frameDelay, duration - elapsed));
      encoder.addFrame(frame.data, delay, bounds);
      onProgress(Math.min(duration, elapsed + delay), duration);
    }
    return { gif: encoder.finish(), shortPreview: seconds > MAX_PREVIEW_SECONDS };
  } finally {
    for (const result of results) if (result.status === "fulfilled") result.value[1].close();
  }
}
