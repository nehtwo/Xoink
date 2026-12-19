import { GifEncoder } from "./gif.js";
import { mediaUrl, readBytes, streamUrl } from "./media.js";
import { createPostCanvas } from "./post-image.js";
import { gifExportQuality } from "./copy-options.js";

const MAX_PREVIEW_SECONDS = 12;

function clearVideo(video) {
  video.removeAttribute("src");
  video.load();
}

async function prepareVideo(rawUrl, signal, waitForVideo, loadMp4) {
  const playlist = streamUrl(rawUrl);
  const url = mediaUrl(rawUrl) ?? playlist;
  if (!url || url.origin !== "https://video.twimg.com") throw new Error("This video source is unavailable.");
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.muted = true;
  let blobUrl;
  async function loadBlob(blob) {
    blobUrl = URL.createObjectURL(blob);
    video.removeAttribute("crossorigin");
    await waitForVideo(video, "loadeddata", signal, () => { video.src = blobUrl; });
  }
  try {
    if (loadMp4) {
      await loadBlob(await loadMp4(url.href));
    } else if (playlist) {
      const { streamMp4 } = await import("./stream-mp4.js");
      await loadBlob(await streamMp4(url.href, 64 * 1024 * 1024, signal));
    } else {
      try {
        const remoteSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
        await waitForVideo(video, "loadeddata", remoteSignal, () => { video.src = url.href; });
      } catch {
        signal.throwIfAborted();
        clearVideo(video);
        const response = await fetch(url.href, { credentials: "omit", redirect: "error", signal, referrerPolicy: "no-referrer" });
        if (!response.ok) throw new Error("X didn’t return a playable video for this post.");
        const bytes = await readBytes(response, 30 * 1024 * 1024, "That video is too large for the local GIF fallback.");
        await loadBlob(new Blob(bytes, { type: "video/mp4" }));
      }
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

export async function preparePostTrim(job, signal, waitForVideo, fetchMp4) {
  const sources = new Map();
  const blobs = new Map();
  let remaining = 128 * 1024 * 1024;
  let preview;
  try {
    for (const [key, url] of job.clips) {
      const source = await prepareVideo(url, signal, waitForVideo, async href => {
        if (!blobs.has(href)) {
          if (remaining <= 0) throw new Error("The videos in this post exceed the 128 MiB trim limit.");
          const blob = await fetchMp4(href, signal, remaining);
          remaining -= blob.size;
          blobs.set(href, blob);
        }
        return blobs.get(href);
      });
      sources.set(key, source);
      if (!preview || source.video.duration > preview.duration) preview = source.video;
    }
    return { preview, videos: new Map([...sources].map(([key, { video }]) => [key, video])) };
  } catch (error) {
    for (const source of sources.values()) source.close();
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

function seekClips(clips, elapsed, signal, waitForVideo) {
  return Promise.all([...clips.values()].map(video => {
    const time = Math.max(0, Math.min(elapsed / 100, video.duration - 0.001));
    if (!video.seeking && Math.abs(video.currentTime - time) < 0.00001) return;
    return waitForVideo(video, "seeked", signal, () => { video.currentTime = time; });
  }));
}

export async function renderPostGif(job, signal, waitForVideo, onProgress, selection) {
  const results = selection ? [] :
    await Promise.allSettled(job.clips.map(async ([key, url]) => [key, await prepareVideo(url, signal, waitForVideo)]));
  try {
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
    const clips = selection?.videos ?? new Map(results.map(({ value: [key, source] }) => [key, source.video]));
    if (selection) await seekClips(clips, selection.start, signal, waitForVideo);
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
    const duration = selection ? selection.end - selection.start : Math.max(2, Math.round(Math.min(MAX_PREVIEW_SECONDS, seconds) * 100));
    const frameDelay = quality.postFrameDelay;
    function delayAt(elapsed) {
      const delay = Math.min(frameDelay, duration - elapsed);
      return duration - elapsed - delay === 1 ? delay + 1 : delay;
    }
    const firstDelay = delayAt(0);
    encoder.addFrame(initial.data, firstDelay);
    onProgress(firstDelay, duration);
    if (!selection) await Promise.all([...clips.values()].map(video => video.play()));
    const start = performance.now();
    for (let elapsed = firstDelay; elapsed < duration;) {
      signal.throwIfAborted();
      // Buffered clips can seek exactly. Quick exports sample playback for streaming MP4s.
      if (selection) await seekClips(clips, selection.start + elapsed, signal, waitForVideo);
      else await waitUntil(start + elapsed * 10, signal);
      for (const { video, x, y, width, height } of regions) out.drawImage(video, x, y, width, height);
      const frame = out.getImageData(bounds.x, bounds.y, bounds.width, bounds.height);
      if (mask) {
        for (let index = 0; index < mask.length; index++) {
          if (!mask[index]) frame.data[index * 4 + 3] = 0;
        }
      }
      const delay = delayAt(elapsed);
      encoder.addFrame(frame.data, delay, bounds);
      elapsed += delay;
      onProgress(elapsed, duration);
    }
    return { gif: encoder.finish(), shortPreview: !selection && seconds > MAX_PREVIEW_SECONDS };
  } finally {
    for (const result of results) if (result.status === "fulfilled") result.value[1].close();
  }
}
