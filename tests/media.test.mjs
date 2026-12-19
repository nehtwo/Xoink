import assert from "node:assert/strict";
import test from "node:test";
import { embedUrl, filename, mediaUrl, mergeMedia, parsePost, readBytes, readEmbed, readPageMedia } from "../extension/media.js";
import { GifEncoder } from "../extension/gif.js";
import { pickPlayerMedia } from "../extension/player-media.js";
import { inspectMp4 } from "../extension/mp4.js";
import { inkAt, palettes } from "../extension/palette.js";
import { getCopyOptions, gifExportQuality } from "../extension/copy-options.js";
import { postImageUrl, readFullText, readPublicPost } from "../extension/post-data.js";

test("post captures reject off-host images and recover full long-post text by exact ID", () => {
  const id = "1731414459531342178";
  assert.equal(postImageUrl("https://pbs.twimg.com/media/fixture.png"), "https://pbs.twimg.com/media/fixture.png");
  assert.equal(postImageUrl("https://pbs.twimg.com.example.test/media/fixture.png"), "");
  assert.equal(postImageUrl("https://pbs.twimg.com/other/fixture.png"), "");
  assert.equal(readFullText({ id_str: id, text: "This is still truncated…" }, id, "This is still truncated"), "");
  assert.equal(readFullText({ id_str: "123", text: "Some other post" }, id, "Excerpt"), "");
  const note = { id_str: id, note_tweet: { text: "The full text carries on…"} };
  assert.equal(readFullText(note, id, "The full text"), "The full text carries on…");
});

test("copy settings default to enabled and preserve independent opt-outs", async () => {
  const original = globalThis.chrome;
  let saved = {};
  globalThis.chrome = { storage: { local: { get: async defaults => ({ ...defaults, ...saved }) } } };
  try {
    assert.deepEqual(await getCopyOptions(), { postBorder: true, postWatermark: true, postDitherAmount: 50, gifQuality: 50 });
    saved = { postBorder: false };
    assert.deepEqual(await getCopyOptions(), { postBorder: false, postWatermark: true, postDitherAmount: 50, gifQuality: 50 });
    saved = { postWatermark: false, postDitherAmount: 0, gifQuality: 80 };
    assert.deepEqual(await getCopyOptions(), { postBorder: true, postWatermark: false, postDitherAmount: 0, gifQuality: 80 });
    saved = { postDitherAmount: 120, gifQuality: -2 };
    assert.equal((await getCopyOptions()).postDitherAmount, 100);
    assert.equal((await getCopyOptions()).gifQuality, 0);
  } finally {
    if (original === undefined) delete globalThis.chrome;
    else globalThis.chrome = original;
  }
});

test("GIF quality increases output dimensions and motion sampling within the encoder limits", () => {
  const small = gifExportQuality(0);
  const standard = gifExportQuality();
  const high = gifExportQuality(100);
  assert.deepEqual([small.edge, standard.edge, high.edge], [240, 640, 1080]);
  assert.deepEqual([small.frameDelay, standard.frameDelay, high.frameDelay], [14, 6, 4]);
  assert.deepEqual([small.colors, high.colors], [64, 256]);
  assert.ok(small.postScale < standard.postScale && standard.postScale < high.postScale);
  assert.ok(small.postFrameDelay > standard.postFrameDelay && standard.postFrameDelay > high.postFrameDelay);
});

test("a public post link can be exported without relying on X page buttons", () => {
  const requested = parsePost("https://x.com/example/status/1731414459531342178");
  const data = {
    id_str: requested.id, text: "Visible text &amp; an attachment https://t.co/image",
    user: { name: "Avery", screen_name: "example" },
    entities: { media: [{ url: "https://t.co/image" }] },
    mediaDetails: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/example.png" }],
    favorite_count: 12,
  };
  assert.equal(readPublicPost({ ...data, id_str: "123" }, requested), null);
  const post = readPublicPost(data, requested);
  assert.equal(post.handle, "@example");
  assert.equal(post.text, "Visible text & an attachment");
  assert.deepEqual(post.metrics, ["12 likes"]);
  assert.equal(post.media[0].url, "https://pbs.twimg.com/media/example.png");
});

test("every Javil palette meets AA contrast and the Bayer midtone inks eight cells", () => {
  function luminance(hex) {
    const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
    const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  for (const palette of Object.values(palettes)) {
    for (const role of ["dither", "highlight"]) {
      const light = Math.max(luminance(palette.base), luminance(palette[role]));
      const dark = Math.min(luminance(palette.base), luminance(palette[role]));
      assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, `${palette.name} ${role}`);
    }
  }
  const cells = Array.from({ length: 16 }, (_, index) => inkAt(index % 4, Math.floor(index / 4), 0.5));
  assert.equal(cells.filter(Boolean).length, 8);
});

const id = "1731414459531342178";
const videoBase = "https://video.twimg.com/amplify_video/1731414393936551936";
const videoSmall = videoBase + "/vid/avc1/320x568/video-small.mp4?tag=14";
const videoLarge = videoBase + "/vid/avc1/576x1024/video-large.mp4?tag=14";
const poster = "https://pbs.twimg.com/amplify_video_thumb/1731414393936551936/img/poster.jpg";
const gifSource = "https://video.twimg.com/tweet_video/animation.mp4";

test("normalizes post links and rejects lookalike hosts", () => {
  assert.deepEqual(parsePost(` twitter.com/account/status/${id}/video/1?s=20 `), {
    id, url: `https://x.com/account/status/${id}`,
  });
  assert.equal(parsePost(`https://x.com/i/web/status/${id}`).id, id);
  for (const raw of [
    `https://x.com.example.test/account/status/${id}`, `https://me@x.com/account/status/${id}`,
    `http://x.com/account/status/${id}`, `https://x.com/account/status/${id}/other`, "https://x.com/home",
  ]) assert.equal(parsePost(raw), null);
});

test("limits media URLs to supported HTTPS CDN paths", () => {
  assert.equal(mediaUrl(videoLarge + "#ignored").href, videoLarge);
  assert.equal(mediaUrl("https://pbs.twimg.com/media/animation.gif").pathname, "/media/animation.gif");
  for (const raw of [
    "https://video.twimg.com.example.test/tweet_video/animation.mp4",
    "https://name@video.twimg.com/tweet_video/animation.mp4",
    "https://video.twimg.com/tweet_video/a.m3u8",
    "https://video.twimg.com/tweet_video/a%2fb.mp4",
    "https://pbs.twimg.com/media/a.jpg",
    "blob:https://x.com/tweet_video/a.mp4",
  ]) assert.equal(mediaUrl(raw), null);
});

test("chooses the highest bitrate per item and deduplicates legacy embed fields", () => {
  const data = {
    id_str: id,
    mediaDetails: [
      { type: "photo", media_url_https: poster },
      { type: "video", media_url_https: poster, video_info: { variants: [
        { url: videoBase + "/pl/list.m3u8", content_type: "application/x-mpegURL" },
        { url: videoSmall, bitrate: 632000, content_type: "video/mp4" },
        { url: videoLarge, bitrate: 2176000, content_type: "video/mp4" },
      ] } },
      { type: "animated_gif", video_info: { variants: [{ url: gifSource, bitrate: 0 }] } },
    ],
    video: { variants: [{ src: videoSmall, type: "video/mp4" }] },
  };
  assert.equal(readEmbed(data, "123").state, "unavailable");
  const { items } = readEmbed(data, id);
  assert.deepEqual(items.map(item => [item.kind, item.url]), [["video", videoLarge], ["gif", gifSource]]);
  assert.equal(items[0].poster, poster);
});

test("uses only player-associated resource timing URLs on the current page", () => {
  const page = readPageMedia({
    players: [{ poster, urls: [] }, { poster: "https://pbs.twimg.com/tweet_video_thumb/animation.jpg", urls: [] }],
    resources: [videoSmall, videoLarge, "https://video.twimg.com/tweet_video/other.mp4"],
  });
  assert.deepEqual(page.map(item => item.url), [videoLarge, gifSource]);
  const denied = readEmbed({
    id_str: id,
    mediaDetails: [{ type: "video", media_url_https: poster, allow_download: false }],
    video: { variants: [{ src: videoSmall }] },
  }, id);
  assert.deepEqual(mergeMedia(denied, page).map(item => item.url), [gifSource]);
});

test("reports playlist-only media and unavailable posts separately", () => {
  const playlist = videoBase + "/pl/list.m3u8";
  const embed = readEmbed({ id_str: id, video: { variants: [{ src: playlist }] } }, id);
  assert.equal(embed.state, "stream");
  assert.equal(embed.items[0].url, playlist);
  assert.equal(readEmbed({}, id).state, "unavailable");
  assert.equal(readEmbed({ id_str: id, mediaDetails: [] }, id).state, "ready");
});

test("uses a paused player's own configured variants and honors its download restriction", () => {
  const playlist = videoBase + "/pl/list.m3u8";
  const player = {
    poster, urls: [],
    config: { variants: [
      { url: "https://video.twimg.com/amplify_video/999/pl/other.m3u8" },
      { url: "https://example.com/video.mp4" },
      { url: playlist },
    ] },
  };
  const embed = { state: "network", items: [] };
  const page = readPageMedia({ players: [player], resources: [] });
  assert.deepEqual(page.map(item => item.url), [playlist]);
  assert.equal(pickPlayerMedia(embed, { player, onlyPlayer: true }).item.url, playlist);
  player.config.blocked = true;
  const knownEmbed = readEmbed({ id_str: id, video: { variants: [{ url: videoLarge }] } }, id);
  assert.equal(pickPlayerMedia(knownEmbed, { player, onlyPlayer: true }), null);
  assert.deepEqual(readPageMedia({ players: [player], resources: [] }), []);
});

test("player selection matches the clicked poster in a mixed-media post", () => {
  const embed = readEmbed({
    id_str: id,
    mediaDetails: [
      { type: "video", video_info: { variants: [{ url: videoSmall, bitrate: 632000 }, { url: videoLarge, bitrate: 2176000 }] } },
      { type: "animated_gif", video_info: { variants: [{ url: gifSource }] } },
    ],
  }, id);
  const clickedVideo = { player: { poster, urls: ["blob:https://x.com/random"] }, onlyPlayer: false };
  const clickedGif = { player: { poster: "https://pbs.twimg.com/tweet_video_thumb/animation?format=jpg&name=small", urls: [] }, onlyPlayer: false };
  assert.equal(pickPlayerMedia(embed, clickedVideo).item.url, videoLarge);
  assert.equal(pickPlayerMedia(embed, clickedGif).item.url, gifSource);
  assert.equal(pickPlayerMedia(embed, clickedGif).index, 2);
  assert.equal(pickPlayerMedia(embed, { player: { poster: "", urls: [] }, onlyPlayer: false }), null);
});

test("player selection ignores another file when a single player has a different media identity", () => {
  const embed = readEmbed({
    id_str: id,
    video: { variants: [{ src: gifSource }] },
  }, id);
  assert.equal(pickPlayerMedia(embed, { player: { poster, urls: [] }, onlyPlayer: true }), null);
  assert.equal(pickPlayerMedia(embed, { player: { poster: "", urls: [] }, onlyPlayer: true }).item.url, gifSource);
});

test("a player's MP4 initialization URL cannot outrank the post's downloadable video", () => {
  const init = videoBase + "/vid/avc1/1280x720/init.mp4";
  const hit = { player: { poster, urls: [init] }, resources: [init], onlyPlayer: true };
  const embed = readEmbed({ id_str: id, video: { variants: [{ src: videoLarge }] } }, id);
  assert.equal(pickPlayerMedia(embed, hit).item.url, videoLarge);
  assert.equal(pickPlayerMedia(embed, hit).item.source, "embed");
});

function mp4Box(type, ...parts) {
  const content = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + content.length);
  header.write(type, 4, "ascii");
  return Buffer.concat([header, content]);
}

test("direct MP4 checks reject initialization files, media fragments, audio-only files and error pages", async () => {
  const ftyp = mp4Box("ftyp", Buffer.from("isom0000"));
  const mdat = mp4Box("mdat", Buffer.alloc(150000));
  const makeTrack = (handler, codec) => mp4Box("trak", mp4Box("mdia",
    mp4Box("hdlr", Buffer.alloc(8), Buffer.from(handler)),
    mp4Box("minf", mp4Box("stbl", mp4Box("stsd", Buffer.alloc(8), mp4Box(codec))))));
  const video = mp4Box("moov", makeTrack("vide", "avc1"));
  const audio = mp4Box("moov", makeTrack("soun", "mp4a"));
  const check = bytes => inspectMp4((offset, size) => bytes.subarray(offset, offset + size), bytes.length);

  assert.equal(await check(Buffer.concat([ftyp, video, mdat])), true);
  assert.equal(await check(Buffer.concat([ftyp, mdat, video])), true);
  assert.equal(await check(Buffer.concat([ftyp, video])), false);
  assert.equal(await check(Buffer.concat([mp4Box("moof"), mdat])), false);
  assert.equal(await check(Buffer.concat([ftyp, audio, mdat])), false);
  assert.equal(await check(Buffer.from("<html><head></head><body>File expired</body></html>")), false);
});

test("validates download names and creates a scoped embed request", () => {
  assert.equal(filename(id, 2, "gif", "gif"), `x-${id}-gif-2.gif`);
  assert.throws(() => filename("../bad", 1, "gif", "gif"));
  assert.throws(() => filename(id, 0, "gif", "gif"));
  const url = new URL(embedUrl(id));
  assert.equal(url.origin, "https://cdn.syndication.twimg.com");
  assert.equal(url.searchParams.get("id"), id);
  assert.match(url.searchParams.get("token"), /^[1-9a-z]+$/);
});

test("enforces stream size limits even without a content-length header", async () => {
  const response = new Response(new Uint8Array([1, 2, 3]));
  const chunks = await readBytes(response, 3, "too large");
  assert.deepEqual([...chunks[0]], [1, 2, 3]);
  await assert.rejects(readBytes(new Response(new Uint8Array(4)), 3, "too large"), /too large/);
  await assert.rejects(readBytes(new Response("x", { headers: { "content-length": "4" } }), 3, "too large"), /too large/);
});

test("writes GIF89a image data with declared dimensions and a trailer", async () => {
  const gif = new GifEncoder(2, 3);
  assert.throws(() => gif.finish(), /no frames/);
  gif.addFrame(new Uint8Array(24), 8);
  gif.addFrame(new Uint8Array(24).fill(255), 8);
  const result = gif.finish();
  const bytes = new Uint8Array(await result.arrayBuffer());
  assert.equal(result.type, "image/gif");
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 6)), "GIF89a");
  assert.deepEqual([...bytes.subarray(6, 10)], [2, 0, 3, 0]);
  assert.equal(bytes.at(-1), 0x3b);
});
