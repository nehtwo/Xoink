export const copyDefaults = { postBorder: true, postWatermark: true, postDitherAmount: 50, gifQuality: 50 };

export function normalizePercent(value, fallback) {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : fallback;
}

export function gifExportQuality(value) {
  const fraction = normalizePercent(value, copyDefaults.gifQuality) / 50;
  const interpolate = (minimum, middle, maximum) => fraction <= 1
    ? minimum + (middle - minimum) * fraction
    : middle + (maximum - middle) * (fraction - 1);
  return {
    edge: Math.round(interpolate(240, 640, 1080)),
    frameDelay: Math.round(interpolate(14, 6, 4)),
    pixelBudget: interpolate(9_000_000, 45_000_000, 120_000_000),
    colors: Math.round(interpolate(64, 256, 256)),
    postScale: interpolate(0.65, 1, 1.5),
    postFrameDelay: Math.round(interpolate(18, 10, 6)),
  };
}

export async function getCopyOptions() {
  const saved = await chrome.storage.local.get(copyDefaults);
  return {
    postBorder: saved.postBorder !== false,
    postWatermark: saved.postWatermark !== false,
    postDitherAmount: normalizePercent(saved.postDitherAmount, copyDefaults.postDitherAmount),
    gifQuality: normalizePercent(saved.gifQuality, copyDefaults.gifQuality),
  };
}
