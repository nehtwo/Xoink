const maxClip = 2000;
const minClip = 2;

export function initClipEditor({ waitForVideo, run, showStatus }) {
  const editor = document.querySelector("#clip-editor");
  const picker = document.querySelector("#clip-file");
  const selection = document.querySelector("#clip-selection");
  const video = document.querySelector("#clip-video");
  const startTime = document.querySelector("#clip-start");
  const endTime = document.querySelector("#clip-end");
  const startSlider = document.querySelector("#clip-start-slider");
  const endSlider = document.querySelector("#clip-end-slider");
  const clipLength = document.querySelector("#clip-length");
  const preview = document.querySelector("#preview-clip");
  const save = document.querySelector("#save-clip");
  let file;
  let previewUrl;
  let loading;
  let duration = 0;
  let start = 0;
  let end = 0;
  let previewing = false;

  function syncSelection() {
    const length = end - start;
    startTime.max = (end - minClip) / 100;
    endTime.min = (start + minClip) / 100;
    startTime.value = startSlider.value = (start / 100).toFixed(2);
    endTime.value = endSlider.value = (end / 100).toFixed(2);
    startSlider.setAttribute("aria-valuetext", `${startTime.value} seconds`);
    endSlider.setAttribute("aria-valuetext", `${endTime.value} seconds`);
    clipLength.textContent = length > maxClip
      ? `${(length / 100).toFixed(2)} s selected · Choose 20 s or less`
      : `${(length / 100).toFixed(2)} s selected · 20 s max`;
    save.disabled = length > maxClip;
  }

  function stopPreview() {
    previewing = false;
    video.pause();
    preview.textContent = "Preview clip";
  }

  function changeTime(isStart, input) {
    stopPreview();
    const value = Math.round(input.valueAsNumber * 100);
    if (Number.isFinite(value)) {
      if (isStart) start = Math.max(0, Math.min(value, end - minClip));
      else end = Math.max(start + minClip, Math.min(value, duration));
      video.currentTime = (isStart ? start : end) / 100;
    }
    syncSelection();
  }

  picker.addEventListener("change", async () => {
    loading?.abort();
    const request = new AbortController();
    loading = request;
    stopPreview();
    selection.hidden = true;
    video.removeAttribute("src");
    video.load();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const selected = picker.files[0];
    file = undefined;
    previewUrl = undefined;
    if (!selected) {
      showStatus("");
      return;
    }
    showStatus("Loading video…");
    previewUrl = URL.createObjectURL(selected);
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
      await waitForVideo(video, "loadeddata", signal, () => { video.src = previewUrl; });
      signal.throwIfAborted();
      duration = Math.floor(video.duration * 100);
      if (!Number.isFinite(duration) || duration < minClip || !video.videoWidth || !video.videoHeight) {
        throw new Error("Choose a video with a readable duration and picture.");
      }
      file = selected;
      start = 0;
      end = Math.min(duration, maxClip);
      startSlider.max = (duration - minClip) / 100;
      endSlider.max = endTime.max = duration / 100;
      syncSelection();
      selection.hidden = false;
      showStatus("");
    } catch (error) {
      if (request.signal.aborted) return;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(previewUrl);
      previewUrl = undefined;
      picker.value = "";
      showStatus(error.name === "TimeoutError"
        ? "The video took too long to open. Choose it again or try another file."
        : "Chrome couldn’t open this video. Try another MP4 or WebM file.", true);
    }
  });

  startTime.addEventListener("change", () => changeTime(true, startTime));
  endTime.addEventListener("change", () => changeTime(false, endTime));
  startSlider.addEventListener("input", () => changeTime(true, startSlider));
  endSlider.addEventListener("input", () => changeTime(false, endSlider));

  video.addEventListener("timeupdate", () => {
    if (!previewing || video.currentTime < end / 100) return;
    stopPreview();
    video.currentTime = end / 100;
  });
  video.addEventListener("pause", stopPreview);
  preview.addEventListener("click", async () => {
    if (previewing) {
      stopPreview();
      return;
    }
    video.currentTime = start / 100;
    previewing = true;
    preview.textContent = "Pause clip";
    try {
      await video.play();
    } catch (error) {
      stopPreview();
      if (error.name !== "AbortError") showStatus("Chrome couldn’t preview this clip.", true);
    }
  });

  save.addEventListener("click", async () => {
    if (!file || end - start > maxClip || selection.disabled) return;
    stopPreview();
    const stem = file.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_. -]/gu, "_").slice(0, 96).trim();
    picker.disabled = selection.disabled = true;
    video.controls = false;
    try {
      await run({ file, start, end, name: `xoink-${stem || "video"}.gif` });
    } finally {
      picker.disabled = selection.disabled = false;
      video.controls = true;
      save.focus({ preventScroll: true });
    }
  });

  editor.hidden = false;
  picker.disabled = false;
}
