import { lookupEmbed, parsePost } from "./media.js";

function plain(value, limit) {
  return typeof value === "string" ? value.slice(0, limit).replace(/\r\n?/g, "\n").trim() : "";
}

export function postImageUrl(value) {
  if (typeof value !== "string" || value.length > 4096) return "";
  try {
    const url = new URL(value);
    return url.origin === "https://pbs.twimg.com" && !url.username && !url.password &&
      /^\/(?:profile_images|media|card_img|tweet_video_thumb|ext_tw_video_thumb|amplify_video_thumb)\//.test(url.pathname)
      ? url.href : "";
  } catch {
    return "";
  }
}

function decodeText(text) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, key) => entities[key]);
}

function postText(data) {
  const note = data.note_tweet?.note_tweet_results?.result ?? data.note_tweet_results?.result ?? data.note_tweet;
  let text = plain(note?.text ?? data.full_text ?? data.extended_tweet?.full_text ?? data.text, 30001);
  const links = data.entities;
  for (const media of Array.isArray(links?.media) ? links.media : []) {
    if (typeof media.url === "string" && text.endsWith(` ${media.url}`)) text = text.slice(0, -(media.url.length + 1)).trimEnd();
  }
  for (const link of Array.isArray(links?.urls) ? links.urls : []) {
    if (typeof link.url === "string" && typeof link.display_url === "string") text = text.replaceAll(link.url, link.display_url);
  }
  return { text: decodeText(text), completeNote: Boolean(note?.text) };
}

export function readFullText(data, id, excerpt) {
  if (!data || String(data.id_str ?? data.id) !== id || data.__typename === "TweetTombstone") return "";
  const { text, completeNote } = postText(data);
  const visible = plain(excerpt, 30000).replace(/(?:\.{3}|…)\s*$/, "").trimEnd();
  if (completeNote) return text;
  return !/(?:…|\.\.\.)$/.test(text) && text.length > visible.length ? text : "";
}

export function readPublicPost(data, requested, depth = 0) {
  if (!data || String(data.id_str ?? data.id) !== requested.id || data.__typename === "TweetTombstone") return null;
  const user = data.user;
  if (!user?.name && !user?.screen_name) return null;
  const timestamp = new Date(data.created_at);
  const date = Number.isNaN(timestamp.valueOf()) ? "" :
    new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(timestamp) + " UTC";
  const details = Array.isArray(data.mediaDetails) && data.mediaDetails.length ? data.mediaDetails :
    [...(Array.isArray(data.photos) ? data.photos : []), ...(data.video ? [data.video] : [])];
  const media = details.slice(0, 4).map(item => ({
    url: item?.media_url_https ?? item?.url ?? item?.poster ?? "",
    kind: item?.type === "animated_gif" ? "gif" : item?.type === "video" || item === data.video ? "video" : "photo",
    sources: [],
  }));
  const quoted = data.quoted_tweet;
  const quoteUser = quoted?.user?.screen_name;
  const quoteId = quoted?.id_str;
  const quoteLink = typeof quoteUser === "string" && typeof quoteId === "string" ? parsePost(`https://x.com/${quoteUser}/status/${quoteId}`) : null;
  const metrics = [
    ["conversation_count", "replies"], ["retweet_count", "reposts"], ["favorite_count", "likes"],
    ["bookmark_count", "bookmarks"], ["view_count", "views"],
  ].flatMap(([field, label]) => Number.isSafeInteger(data[field]) && data[field] >= 0 ? [`${data[field].toLocaleString("en")} ${label}`] : []);
  const { text, completeNote } = postText(data);
  return {
    url: requested.url,
    name: user.name || user.screen_name,
    handle: user.screen_name ? `@${user.screen_name}` : "",
    verified: user.is_blue_verified === true || user.verified === true || Boolean(user.verified_type),
    avatar: user.profile_image_url_https,
    mode: "dark",
    text,
    truncated: data.truncated === true && !completeNote,
    rtl: /^(?:ar|fa|he|ur)(?:-|$)/.test(data.lang ?? ""),
    date,
    media,
    metrics,
    quote: depth === 0 && quoteLink ? readPublicPost(quoted, quoteLink, 1) : null,
  };
}

export async function preparePost(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || ![0, 1].includes(depth)) throw new Error("Couldn’t read this post.");
  if (typeof raw.text === "string" && raw.text.length > 30000) throw new Error("This post is too long to copy into one image.");
  let text = plain(raw.text, 30000);
  const media = (Array.isArray(raw.media) ? raw.media : []).slice(0, 4).map(entry => ({
    url: postImageUrl(entry?.url),
    kind: ["video", "gif"].includes(entry?.kind) ? entry.kind : "photo",
  }));
  const post = parsePost(raw.url);
  const data = post && (raw.truncated || media.some(item => !item.url)) ? (await lookupEmbed(post.id)).data : null;
  if (raw.truncated) {
    text = post ? readFullText(data, post.id, text) : "";
    if (!text) throw new Error("Open the full post or select Show more, then copy again.");
  }
  if (post && String(data?.id_str ?? data?.id) === post.id && Array.isArray(data.mediaDetails) &&
      data.mediaDetails.length === media.length) {
    for (const [index, item] of media.entries()) {
      if (!item.url) item.url = postImageUrl(data.mediaDetails[index]?.media_url_https);
    }
  }
  if (text.length > 30000) throw new Error("This post is too long to copy into one image.");
  const name = plain(raw.name, 100);
  const handle = plain(raw.handle, 32);
  const quote = depth === 0 && raw.quote ? await preparePost(raw.quote, 1) : null;
  if ((!name && !handle) || (!text && !media.length && !quote)) throw new Error("Couldn’t read the full post. Open it on X and try again.");
  return {
    name: name || handle,
    handle,
    text,
    date: plain(raw.date, 80),
    avatar: postImageUrl(raw.avatar),
    verified: raw.verified === true,
    rtl: raw.rtl === true,
    mode: ["dark", "dim", "light"].includes(raw.mode) ? raw.mode : "dark",
    background: typeof raw.background === "string" && /^#[0-9a-f]{6}$/i.test(raw.background) ? raw.background : undefined,
    metrics: (Array.isArray(raw.metrics) ? raw.metrics : []).slice(0, 5).map(metric => plain(metric, 32)).filter(Boolean),
    media,
    quote,
  };
}
