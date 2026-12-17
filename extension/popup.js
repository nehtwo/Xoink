import { filename, findEmbed, isXPage, mediaUrl, mergeMedia, openGifExport, parsePost, readPageMedia, startDownload } from "./media.js";
import { scanXPage } from "./scan.js";
import { verifyDirectMp4 } from "./mp4.js";

const lookup = document.querySelector("#lookup");
const input = document.querySelector("#post-url");
const nearby = document.querySelector("#nearby");
const postList = document.querySelector("#post-list");
const status = document.querySelector("#status");
const results = document.querySelector("#results");
let activeLookup;
let tabId;
let tabSnapshot;

function setStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

async function readTab() {
  if (!Number.isInteger(tabId)) return null;
  try {
    const [scan] = await chrome.scripting.executeScript({ target: { tabId }, func: scanXPage });
    return scan?.result ?? null;
  } catch {
    return null;
  }
}

function makeButton(text, className) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  return button;
}

function renderNearby(snapshot) {
  postList.replaceChildren();
  for (const entry of (snapshot?.posts ?? []).slice(0, 6)) {
    const post = parsePost(entry.url);
    if (!post) continue;
    const button = makeButton(`${entry.label} · …${post.id.slice(-5)}`, "nearby-button");
    button.title = post.url;
    button.addEventListener("click", () => {
      input.value = post.url;
      void search(post);
    });
    postList.append(button);
  }
  nearby.hidden = postList.childElementCount === 0;
}

function renderResults(items, post, controller) {
  const cards = document.createDocumentFragment();
  for (const [index, item] of items.entries()) {
    const card = document.createElement("li");
    const preview = document.createElement("div");
    preview.className = "preview";
    preview.setAttribute("aria-hidden", "true");
    preview.textContent = item.kind === "gif" ? "GIF" : "MP4";
    if (item.poster) {
      const img = new Image();
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => img.remove(), { once: true });
      img.src = item.poster;
      preview.append(img);
    }
    const details = document.createElement("div");
    details.className = "media-details";
    const title = document.createElement("strong");
    const label = item.kind === "gif" ? "Animated GIF" : "Video";
    title.textContent = items.length > 1 ? `${label} ${index + 1}` : label;
    const format = document.createElement("small");
    format.textContent = [item.height ? `${item.height}p` : "", item.format.toUpperCase()].filter(Boolean).join(" · ");
    details.append(title, format);
    const actions = document.createElement("div");
    actions.className = "media-actions";
    const save = makeButton(`Save ${item.format.toUpperCase()}`, "primary");
    save.setAttribute("aria-label", `Save ${title.textContent} as ${item.format.toUpperCase()}`);
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        const url = mediaUrl(item.url);
        if (!url) throw new Error("Invalid media URL");
        if (item.source === "player" && item.format === "mp4" && !await verifyDirectMp4(url.href)) {
          if (!controller.signal.aborted) setStatus("X only exposed an incomplete or unsupported player file.", true);
          return;
        }
        await startDownload(url.href, filename(post.id, index + 1, item.kind, item.format));
        if (!controller.signal.aborted) setStatus("Download sent to Chrome.");
      } catch {
        if (!controller.signal.aborted) setStatus("Chrome could not start the download. Try again.", true);
      } finally {
        save.disabled = false;
      }
    });
    actions.append(save);
    if (item.format === "mp4") {
      const trim = item.kind === "video";
      const convert = makeButton(trim ? "Convert to GIF" : "Save GIF", "secondary");
      convert.setAttribute("aria-label", `Convert ${title.textContent} to a GIF file`);
      convert.addEventListener("click", async () => {
        convert.disabled = true;
        try {
          if (trim && item.source === "player" && !await verifyDirectMp4(item.url)) {
            if (!controller.signal.aborted) setStatus("X only exposed an incomplete or unsupported player file.", true);
            return;
          }
          await openGifExport(item.url, post.id, index + 1, { trim });
        } catch {
          if (!controller.signal.aborted) setStatus("Chrome could not open the GIF converter.", true);
        } finally {
          convert.disabled = false;
        }
      });
      actions.append(convert);
    }
    card.append(preview, details, actions);
    cards.append(card);
  }
  results.replaceChildren(cards);
}

const emptyMessages = {
  ready: "There’s no downloadable video or GIF attached to this post.",
  unavailable: "X didn’t return this post. Check the link or open the post on X and play its media.",
  network: "Couldn’t reach X’s media lookup. Try again or play the media on X and reopen this extension.",
  busy: "X is limiting media lookups. Wait a moment and try again.",
  stream: "X returned a streaming playlist for this post. This extension saves direct MP4 and GIF files.",
};

async function search(post, snapshotPromise = readTab()) {
  activeLookup?.abort();
  const controller = new AbortController();
  activeLookup = controller;
  results.replaceChildren();
  setStatus("Finding media…");

  const [embed, snapshot] = await Promise.all([findEmbed(post.id, controller.signal), snapshotPromise]);
  if (controller.signal.aborted) return;
  const entry = (snapshot ?? tabSnapshot)?.posts.find(candidate => candidate.id === post.id);
  const page = entry ? readPageMedia({ players: entry.players, resources: (snapshot ?? tabSnapshot).resources }) : [];
  const items = mergeMedia(embed, page);
  if (items.length === 0) {
    setStatus(emptyMessages[embed.state], embed.state !== "ready");
    return;
  }
  setStatus(`${items.length} media ${items.length === 1 ? "file" : "files"} available`);
  renderResults(items, post, controller);
}

lookup.addEventListener("submit", event => {
  event.preventDefault();
  const post = parsePost(input.value);
  if (!post) {
    activeLookup?.abort();
    results.replaceChildren();
    input.setAttribute("aria-invalid", "true");
    setStatus("Enter a link to an X post.", true);
    input.focus();
    return;
  }
  input.value = post.url;
  void search(post);
});

input.addEventListener("input", () => input.removeAttribute("aria-invalid"));

const exportStatus = document.querySelector("#post-export-status");
const savePost = document.querySelector("#save-post");
const copyPost = document.querySelector("#copy-post");

async function readPostOnTab(tab, id) {
  if (!isXPage(tab?.url) || !Number.isInteger(tab.id)) return null;
  const target = { tabId: tab.id };
  try {
    await chrome.scripting.executeScript({ target, files: ["post-reader.js"] });
    const [result] = await chrome.scripting.executeScript({
      target,
      func: postId => globalThis.xoinkPosts.readCurrent(postId),
      args: [id],
    });
    return result?.result ?? null;
  } catch {
    return null;
  }
}

async function exportPost(destination) {
  savePost.disabled = copyPost.disabled = true;
  exportStatus.classList.remove("error");
  exportStatus.textContent = "Preparing post…";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const requested = parsePost(input.value.trim() || tab?.url);
    if (!requested) throw new Error("Open a post on X or paste its link above.");
    const snapshot = await readPostOnTab(tab, requested.id);
    const result = await chrome.runtime.sendMessage({
      action: "xoink-export-post", url: requested.url, snapshot, destination,
    });
    if (result?.error) throw new Error(result.error);
    if (result?.opened) {
      exportStatus.textContent = "Post GIF export opened.";
    } else if (result?.downloaded) {
      exportStatus.textContent = "Post PNG sent to Chrome downloads.";
    } else if (result?.png) {
      const bytes = Uint8Array.from(atob(result.png), character => character.charCodeAt(0));
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
      } catch {
        throw new Error("Chrome couldn’t copy the PNG. Use Save post to download it.");
      }
      exportStatus.textContent = "Post image copied.";
    } else {
      throw new Error("Couldn’t export this post. Reload Xoink and try again.");
    }
  } catch (error) {
    exportStatus.classList.add("error");
    exportStatus.textContent = error.message;
  } finally {
    savePost.disabled = copyPost.disabled = false;
  }
}

savePost.addEventListener("click", () => { void exportPost("download"); });
copyPost.addEventListener("click", () => { void exportPost("copy"); });

document.querySelector("#downloads").addEventListener("click", () => {
  void chrome.tabs.create({ url: "chrome://downloads/" }).catch(() => setStatus("Couldn’t open Chrome downloads.", true));
});

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!isXPage(tab?.url)) return;
  tabId = tab.id;
  const snapshotPromise = readTab().then(snapshot => {
    tabSnapshot = snapshot;
    renderNearby(snapshot);
    return snapshot;
  });
  const post = parsePost(tab.url);
  if (post && !input.value && !activeLookup) {
    input.value = post.url;
    await search(post, snapshotPromise);
  }
}

void initialize().catch(() => {});
