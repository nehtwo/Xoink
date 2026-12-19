import { filename, mediaUrl, readBytes, startDownload, streamUrl } from "./media.js";
import { GifEncoder } from "./gif.js";
import { preparePostTrim, renderPostGif } from "./post-animation.js";
import { getCopyOptions, gifExportQuality } from "./copy-options.js";

const status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const keepOpen = document.querySelector("#keep-open");
const cancel = document.querySelector("#cancel");
const retry = document.querySelector("#retry");
const downloads = document.querySelector("#downloads");
const params = new URLSearchParams(location.hash.slice(1));
const trimMode = new URLSearchParams(location.search).has("trim");
const videoMode = !trimMode && new URLSearchParams(location.search).has("video");
if (!trimMode && location.hash) history.replaceState(null, "", location.pathname);
const exportState = document.querySelector("#export-state");
const source = mediaUrl(params.get("source")) ?? streamUrl(params.get("source"));
const postKey = params.get("postJob") ?? "";
const audioKey = params.get("audioJob") ?? "";

async function takeJob(key) {
  if (!/^xoink-(?:post|audio)-export-[a-f0-9-]{36}$/.test(key)) return null;
  try {
    const job = (await chrome.storage.session.get(key))[key];
    await chrome.storage.session.remove(key);
    return job;
  } catch {
    return null;
  }
}
const postJob = !trimMode && postKey ? await takeJob(postKey) : null;
const audioJob = !trimMode && audioKey ? await takeJob(audioKey) : null;
const audioFinished = new Set();
const audioSilent = new Set();
if (audioJob || videoMode) {
  const format = audioJob ? "MP3" : "MP4";
  document.title = `Save ${format} · Xoink`;
  document.querySelector("#export-title").textContent = `${format} EXPORT`;
  document.querySelector("#export-legend").textContent = `Save as ${format}`;
  document.querySelector(".masthead .visually-hidden").textContent = `Xoink ${format} export`;
  progress.setAttribute("aria-label", `${format} conversion progress`);
}
let outputName;
try {
  const postId = params.get("id");
  const index = Number(params.get("index"));
  const format = videoMode ? "mp4" : "gif";
  outputName = postId === "" ? `x-video.${format}` : filename(postId, index, videoMode ? "video" : "gif", format);
} catch {
  // A direct visit to this page has no export job.
}
if (postJob) outputName = /^[1-9][0-9]{0,19}$/.test(postJob.id) ? `x-post-${postJob.id}.gif` : "x-post.gif";
const validSource = source?.origin === "https://video.twimg.com" && outputName;
const postTrim = postJob?.trim && postJob.clips.length > 0;
let postTrimVideos;
let task;

function waitForVideo(video, event, signal, start) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const listeners = new AbortController();
    const options = { signal: listeners.signal, once: true };
    const finish = error => {
      listeners.abort();
      if (error) reject(error);
      else resolve();
    };
    video.addEventListener(event, () => finish(), options);
    video.addEventListener("error", () => finish(new Error("Chrome couldn’t decode this animation.")), options);
    signal.addEventListener("abort", () => finish(signal.reason), options);
    try {
      start();
    } catch (error) {
      finish(error);
    }
  });
}

async function convertVideo(video, signal, quality, range) {
  if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
    throw new Error("Chrome couldn’t read the animation’s duration or dimensions.");
  }
  if (!range && video.duration > 20.01) throw new Error("GIF export supports animations up to 20 seconds. You can still save the MP4.");
  if (video.videoWidth * video.videoHeight > 4096 * 2160) {
    throw new Error(range ? "This video exceeds the supported dimensions. Choose a smaller video."
      : "This animation is too large for GIF export. You can still save the MP4.");
  }
  const start = range?.start ?? 0;
  const duration = range ? range.end - range.start : Math.max(2, Math.round(video.duration * 100));
  if (range && (start < 0 || range.end > Math.floor(video.duration * 100) || duration < 2 || duration > 2000)) {
    throw new Error("Choose a clip of up to 20 seconds within the video.");
  }
  const frames = Math.ceil(duration / quality.frameDelay);
  const scale = Math.min(1, quality.edge / Math.max(video.videoWidth, video.videoHeight),
    Math.sqrt(quality.pixelBudget / (video.videoWidth * video.videoHeight * frames)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw new Error("Chrome couldn’t prepare the GIF canvas.");
  const encoder = new GifEncoder(canvas.width, canvas.height, {
    adaptive: true, refine: true, dither: quality.colors >= 128, colorLimit: quality.colors,
  });
  progress.max = duration;
  progress.value = 0;
  status.textContent = "Converting animation…";
  for (let elapsed = 0; elapsed < duration;) {
    signal.throwIfAborted();
    const time = (start + elapsed) / 100;
    if (time > 0 && video.currentTime !== time) {
      await waitForVideo(video, "seeked", signal, () => { video.currentTime = time; });
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    let delay = Math.min(quality.frameDelay, duration - elapsed);
    if (duration - elapsed - delay === 1) delay++;
    encoder.addFrame(context.getImageData(0, 0, canvas.width, canvas.height).data, delay);
    elapsed += delay;
    progress.value = elapsed;
  }
  return encoder.finish();
}

function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => finish("interrupted"), 120000);
    function finish(state) {
      clearTimeout(deadline);
      chrome.downloads.onChanged.removeListener(onChange);
      if (state === "complete") resolve();
      else reject(new Error("Chrome didn’t finish saving the file. Check Chrome downloads or try again."));
    }
    function onChange(delta) {
      if (delta.id !== id) return;
      const state = delta.state?.current;
      if (state === "complete" || state === "interrupted") finish(state);
    }
    chrome.downloads.onChanged.addListener(onChange);
    chrome.downloads.search({ id }).then(([item]) => {
      if (!item || item.state !== "in_progress") finish(item?.state);
    }).catch(() => finish("interrupted"));
  });
}

async function fetchMp4(url, signal, limit, sizeMessage) {
  if (streamUrl(url)) {
    const { streamMp4 } = await import("./stream-mp4.js");
    return streamMp4(url, limit, signal, sizeMessage);
  }
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!response.ok || !/^(?:video\/mp4|application\/octet-stream)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("X didn’t return a playable MP4. Find the animation again and retry.");
  }
  return new Blob(await readBytes(response, limit, sizeMessage), { type: "video/mp4" });
}

function fetchXClip(url, signal, available = Infinity) {
  const sourceLimit = 64 * 1024 * 1024;
  return fetchMp4(url, signal, Math.min(sourceLimit, available), available < sourceLimit
    ? "The videos in this post exceed the 128 MiB trim limit."
    : "This X video is too large to trim. The source limit is 64 MiB.");
}

async function convertMp4Blob(blob, signal, quality) {
  const inputUrl = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  try {
    await waitForVideo(video, "loadeddata", signal, () => { video.src = inputUrl; });
    return await convertVideo(video, signal, quality);
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(inputUrl);
  }
}

async function mediaGif(signal) {
  const { gifQuality } = await getCopyOptions();
  const blob = await fetchMp4(source.href, signal, 24 * 1024 * 1024,
    "This animation exceeds the 24 MiB GIF export limit. You can still save the MP4.");
  return { gif: await convertMp4Blob(blob, signal, gifExportQuality(gifQuality)), shortPreview: false };
}

async function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  cancel.disabled = true;
  try {
    const id = await startDownload(url, name);
    await waitForDownload(id);
  } finally {
    URL.revokeObjectURL(url);
    cancel.disabled = false;
  }
}

async function exportAudio(signal) {
  const { extractMp3 } = await import("./audio-export.js");
  for (const [index, url] of audioJob.urls.entries()) {
    if (audioFinished.has(index) || audioSilent.has(index)) continue;
    status.textContent = "Reading audio from X…";
    progress.removeAttribute("value");
    const mp3 = await extractMp3(url, signal, (current, total) => {
      status.textContent = "Encoding MP3…";
      progress.max = total;
      progress.value = current;
    });
    if (!mp3) {
      audioSilent.add(index);
      continue;
    }
    status.textContent = "Saving MP3…";
    const suffix = audioJob.urls.length > 1 ? `-audio-${index + 1}` : "";
    await saveBlob(mp3, `${audioJob.name}${suffix}.mp3`);
    audioFinished.add(index);
  }
  if (!audioFinished.size) throw new Error("X didn’t provide a decodable, audible audio track for this post.");
  status.textContent = audioSilent.size ? "MP3 downloaded. Clips without audible audio were skipped."
    : audioFinished.size === 1 ? "MP3 downloaded." : `${audioFinished.size} MP3 files downloaded.`;
}

async function run(clip) {
  exportState.hidden = false;
  task = new AbortController();
  const signal = AbortSignal.any([task.signal, AbortSignal.timeout(120000)]);
  retry.hidden = true;
  cancel.hidden = false;
  cancel.disabled = false;
  progress.hidden = false;
  keepOpen.hidden = false;
  progress.removeAttribute("value");
  status.classList.remove("error");
  status.textContent = clip ? "Reading selected clip…" : "Loading animation from X…";
  try {
    if (audioJob) {
      await exportAudio(signal);
      downloads.hidden = false;
      return;
    }
    if (videoMode) {
      status.textContent = "Preparing video from X…";
      const mp4 = await fetchMp4(source.href, signal, 128 * 1024 * 1024, "MP4 export supports streamed videos up to 128 MiB.");
      signal.throwIfAborted();
      status.textContent = "Saving MP4…";
      await saveBlob(mp4, outputName);
      status.textContent = "MP4 downloaded.";
      downloads.hidden = false;
      return;
    }
    const { gif, shortPreview } = postJob
      ? await renderPostGif(postJob, signal, waitForVideo, (current, total) => {
        status.textContent = "Rendering post GIF…";
        progress.max = total;
        progress.value = current;
      }, clip && { start: clip.start, end: clip.end, videos: postTrimVideos })
      : clip
        ? { gif: await convertVideo(clip.video, signal, gifExportQuality((await getCopyOptions()).gifQuality), clip) }
        : await mediaGif(signal);
    signal.throwIfAborted();
    status.textContent = "Saving GIF…";
    await saveBlob(gif, clip?.name ?? outputName);
    status.textContent = shortPreview ? "Post GIF downloaded with a 12-second preview."
      : postJob ? "Post GIF downloaded." : "GIF downloaded.";
    downloads.hidden = false;
  } catch (error) {
    const canceled = task.signal.aborted;
    status.textContent = canceled ? "Conversion canceled."
      : error.name === "TimeoutError" ? (clip ? "Conversion timed out. Try a shorter clip." : "Conversion timed out. Try again or save the MP4.")
        : error.name === "TypeError" ? (clip ? "Couldn’t read this clip. Choose another selection and try again." : "Couldn’t load the file from X. Try again or save the MP4.")
          : error.message;
    status.classList.toggle("error", !canceled);
    retry.hidden = Boolean(clip);
  } finally {
    progress.hidden = true;
    keepOpen.hidden = true;
    cancel.hidden = true;
  }
}

cancel.addEventListener("click", () => task?.abort());
retry.addEventListener("click", () => void run());
downloads.addEventListener("click", () => {
  void chrome.tabs.create({ url: "chrome://downloads/" }).catch(() => {});
});

if (postTrim || (trimMode && (!params.has("source") || validSource))) {
  document.body.classList.add("trim-mode");
  document.title = postTrim ? "Post GIF · Xoink" : "Video to GIF · Xoink";
  document.querySelector("#export-legend").textContent = "GIF export";
  exportState.hidden = progress.hidden = cancel.hidden = true;
  const { initClipEditor } = await import("./clip-editor.js");
  const remote = validSource ? { url: source.href, name: outputName.replace(/\.gif$/, "-clip.gif") } : null;
  function showStatus(text, error = false) {
    exportState.hidden = !text;
    status.textContent = text;
    status.classList.toggle("error", error);
    downloads.hidden = true;
  }
  if (postTrim) {
    document.querySelector("#clip-heading").textContent = "Post GIF";
    document.querySelector("#save-clip").textContent = "Download post GIF";
    showStatus("Loading post video…");
    try {
      const { preview, videos } = await preparePostTrim(postJob, AbortSignal.timeout(75000), waitForVideo, fetchXClip);
      postTrimVideos = videos;
      document.querySelector("#clip-shared-range").hidden = videos.size < 2;
      initClipEditor({ prepared: { video: preview, name: outputName, initialLength: 1200 }, waitForVideo, run, showStatus });
    } catch (error) {
      showStatus(["TypeError", "TimeoutError"].includes(error.name) ?
        "Couldn’t load the post video. Reopen Download Post (GIF) to try again." : error.message, true);
    }
  } else {
    initClipEditor({ remote, waitForVideo, run, loadMp4: fetchXClip, showStatus });
  }
} else if (!trimMode && (postJob || audioJob || validSource)) {
  void run();
} else {
  status.textContent = postKey || audioKey || trimMode ? "This export expired. Start it again on X." : "Choose a file on X to start an export.";
  progress.hidden = true;
  cancel.hidden = true;
}
