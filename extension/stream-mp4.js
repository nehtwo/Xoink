import { mediaKey, readBytes, streamUrl } from "./media.js";
import {
  AppendOnlyStreamTarget, BlobSource, CustomPathedSource, EncodedAudioPacketSource,
  EncodedPacketSink, EncodedVideoPacketSource, HLS, MP4, Input, Mp4OutputFormat, Output,
} from "./vendor/mediabunny-1.66.8.js";

const PLAYLIST_LIMIT = 256 * 1024;

export async function streamMp4(rawUrl, limit, signal, sizeMessage = "This video is too large to export.") {
  const root = streamUrl(rawUrl);
  if (!root) throw new Error("This X video source is unavailable.");
  const prefix = `/${mediaKey(root)}/`;
  const files = new Map();
  let remaining = limit + 2 * 1024 * 1024;

  async function fetchSource(url) {
    const response = await fetch(url, {
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("X couldn’t provide this video stream.");
    }
    const playlist = Boolean(streamUrl(url.href));
    const bytes = await readBytes(response, playlist ? Math.min(remaining, PLAYLIST_LIMIT) : remaining, sizeMessage);
    const blob = new Blob(bytes);
    remaining -= blob.size;
    if (remaining < 0) throw new Error(sizeMessage);
    if (playlist) {
      const lines = (await blob.text()).split(/\r?\n/).map(line => line.trim());
      if (lines[0] !== "#EXTM3U") throw new Error("X didn’t return a video playlist.");
      if (lines.some(line => /^#EXT-X-(?:SESSION-)?KEY:/i.test(line) &&
          !/^#EXT-X-KEY:METHOD=NONE$/i.test(line))) {
        throw new Error("This video stream is protected.");
      }
      if (lines.some(line => line.startsWith("#EXTINF:")) && !lines.includes("#EXT-X-ENDLIST")) {
        throw new Error("This video stream hasn’t finished yet.");
      }
    }
    return blob;
  }

  const input = new Input({
    source: new CustomPathedSource(root.href, async ({ path }) => {
      signal.throwIfAborted();
      const url = new URL(path, root);
      if (url.origin !== root.origin || url.username || url.password || !url.pathname.startsWith(prefix) ||
          !/^\/[\w./-]+\.(?:m3u8|mp4|m4s)$/i.test(url.pathname)) {
        throw new Error("X provided an unsupported video stream.");
      }
      if (!files.has(url.href)) {
        if (files.size >= 1024) throw new Error("This video stream has too many segments to export.");
        files.set(url.href, fetchSource(url));
      }
      return new BlobSource(await files.get(url.href));
    }),
    formats: [HLS, MP4],
    formatOptions: { hls: { offsetTimestampsByDateTime: false } },
  });
  let output;
  try {
    const video = await input.getPrimaryVideoTrack({ filter: async track => await track.getCodec() === "avc" });
    if (!video) throw new Error("This X stream has no supported video track.");
    const audio = await video.getPrimaryPairableAudioTrack();
    if (audio && await audio.getCodec() !== "aac") throw new Error("This X stream has an unsupported audio track.");
    const parts = [];
    let size = 0;
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: "fragmented" }),
      target: new AppendOnlyStreamTarget(new WritableStream({
        write(part) {
          signal.throwIfAborted();
          size += part.byteLength;
          if (size > limit) throw new Error(sizeMessage);
          parts.push(part.slice());
        },
      })),
    });
    const videoPackets = new EncodedVideoPacketSource("avc");
    output.addVideoTrack(videoPackets);
    const audioPackets = audio ? new EncodedAudioPacketSource("aac") : null;
    if (audioPackets) output.addAudioTrack(audioPackets);
    await output.start();
    const copy = async (track, to) => {
      let config = await track.getDecoderConfig();
      for await (const packet of new EncodedPacketSink(track).packets()) {
        signal.throwIfAborted();
        await to.add(packet, config ? { decoderConfig: config } : undefined);
        config = null;
      }
      to.close();
    };
    await Promise.all([copy(video, videoPackets), audio && copy(audio, audioPackets)]);
    await output.finalize();
    if (!size) throw new Error("The X video stream contained no media.");
    return new Blob(parts, { type: "video/mp4" });
  } catch (error) {
    input.dispose();
    if (output) await output.cancel().catch(() => {});
    throw error;
  } finally {
    input.dispose();
  }
}
