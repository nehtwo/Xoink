import { mediaUrl, readBytes, streamUrl } from "./media.js";

const SAMPLE_RATE = 44100;
const BLOCK = 1152;

export async function extractMp3(source, signal, onProgress) {
  const playlist = streamUrl(source);
  const url = mediaUrl(source) ?? playlist;
  if (!url || url.origin !== "https://video.twimg.com") throw new Error("This MP4 source is unavailable.");
  const limit = 96 * 1024 * 1024;
  const sizeError = "MP3 export supports source files up to 96 MiB.";
  let blob;
  if (playlist) {
    const { streamMp4 } = await import("./stream-mp4.js");
    blob = await streamMp4(url.href, limit, signal, sizeError);
  } else {
    const response = await fetch(url.href, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal });
    if (!response.ok) throw new Error("X couldn’t provide the video for audio extraction.");
    blob = new Blob(await readBytes(response, limit, sizeError), { type: "video/mp4" });
  }
  signal.throwIfAborted();

  const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  let audio;
  try {
    audio = await decoder.decodeAudioData(await blob.arrayBuffer());
  } catch {
    signal.throwIfAborted();
    return null;
  }
  signal.throwIfAborted();
  if (audio.duration > 900) throw new Error("MP3 export supports audio up to 15 minutes.");
  const { Mp3Encoder } = await import("./vendor/lamejs-1.2.7.js");
  const channels = audio.numberOfChannels > 1 ? 2 : 1;
  const left = audio.getChannelData(0);
  const right = channels === 2 ? audio.getChannelData(1) : null;
  const encoder = new Mp3Encoder(channels, SAMPLE_RATE, 128);
  const pcmLeft = new Int16Array(BLOCK);
  const pcmRight = channels === 2 ? new Int16Array(BLOCK) : null;
  const encoded = [];
  let audible = false;

  const pcm = value => {
    if (Math.abs(value) > 0.00003) audible = true;
    const sample = Math.max(-1, Math.min(1, value));
    return sample < 0 ? sample * 32768 : sample * 32767;
  };
  for (let offset = 0, block = 0; offset < audio.length; offset += BLOCK, block++) {
    const length = Math.min(BLOCK, audio.length - offset);
    for (let index = 0; index < length; index++) {
      pcmLeft[index] = pcm(left[offset + index]);
      if (right) pcmRight[index] = pcm(right[offset + index]);
    }
    const bytes = encoder.encodeBuffer(pcmLeft.subarray(0, length), pcmRight?.subarray(0, length));
    if (bytes.length) encoded.push(bytes);
    if (block % 24 === 0) {
      onProgress(offset, audio.length);
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
    }
  }
  if (!audible) return null;
  const tail = encoder.flush();
  if (tail.length) encoded.push(tail);
  onProgress(audio.length, audio.length);
  return new Blob(encoded, { type: "audio/mpeg" });
}
