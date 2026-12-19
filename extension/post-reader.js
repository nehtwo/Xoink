globalThis.xoinkPosts ??= (() => {
  const postSelector = '[data-testid="tweet"], article:not(:has([data-testid="tweet"])), ' +
    '[role="article"]:not(:has(article, [data-testid="tweet"])), ' +
    '[data-testid="cellInnerDiv"]:not(:has(article, [data-testid="tweet"], [role="article"]))';
  const quoteSelector = '[data-testid="quoteTweet"], [role="link"]:has([data-testid="User-Name"]), article article';
  const authorSelector = '[data-testid="User-Name"], [data-anchor-to-hovered-child]';
  const textSelector = '[data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap';
  const replySelector = '[data-testid="reply"], [data-engagement-action="reply"] button';
  const moreSelector = '[data-testid="tweet-text-show-more-link"], [data-testid="showMoreLink"]';
  const playerSelector = '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="videoPlayerContainer"], [data-testid="tweetGif"]';
  const motionSelector = `video, ${playerSelector}, img[src*="_video_thumb/"]`;

  function belongs(node, scope, article) {
    const quote = node.closest(quoteSelector);
    const root = scope.matches(postSelector) ? scope : article;
    return node.closest(postSelector) === root && (scope === article ? !quote || !article.contains(quote) : quote === scope);
  }

  function permalink(scope, article = scope) {
    return [...scope.querySelectorAll('a[href*="/status/"]')].find(link =>
      belongs(link, scope, article) && !link.closest(textSelector) &&
      /^\/(?:i\/web|[\w]{1,15})\/status\/\d+\/?$/.test(link.pathname) && postId(link.href));
  }

  function plainText(node) {
    if (!node || node.nodeType === Node.COMMENT_NODE) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element) || node.matches(`[hidden], [aria-hidden="true"]:not(img), svg, button, ${moreSelector}`)) return "";
    if (node.matches("br")) return "\n";
    if (node.matches("img")) return node.alt || "";
    return [...node.childNodes].map(plainText).join("");
  }

  function playerConfig(node, poster) {
    if (!/^https:\/\/pbs\.twimg\.com\/(?:ext_tw_video|amplify_video)_thumb\/\d+\//.test(poster)) return null;
    let config;
    const receive = event => {
      if (typeof event.detail !== "string" || event.detail.length > 32_768) return;
      try { config = JSON.parse(event.detail); } catch { /* Ignore invalid page data. */ }
    };
    node.addEventListener("xoink:player-config", receive);
    try {
      node.dispatchEvent(new CustomEvent("xoink:read-player-config", { detail: poster, bubbles: true }));
    } finally {
      node.removeEventListener("xoink:player-config", receive);
    }
    return config;
  }

  function owningPost(scope, article) {
    const elements = selector => [...scope.querySelectorAll(selector)].filter(node => belongs(node, scope, article));
    const nameBox = elements(authorSelector)[0];
    const time = elements("time")[0];
    const link = permalink(scope, article);
    const owner = link?.pathname.match(/^\/([\w]{1,15})\/status\//)?.[1];
    const identityText = nameBox?.innerText.split("\n").map(line => line.trim()).filter(Boolean) ?? [];
    const handle = identityText.find(line => /^@[A-Z0-9_]{1,15}$/i.test(line)) ??
      identityText.join(" ").match(/(?:^|\s)(@[A-Z0-9_]{1,15})(?:$|\s|·)/i)?.[1] ?? (owner ? `@${owner}` : "");
    const nameLink = handle && [...(nameBox?.querySelectorAll('a[href^="/"]') ?? [])]
      .find(a => a.pathname.toLowerCase() === `/${handle.slice(1).toLowerCase()}` &&
        a.textContent.trim() && !a.textContent.trim().startsWith("@"));
    const displayName = nameLink?.innerText.trim() || identityText.find(line => !line.startsWith("@") && line !== "·") || "";
    const timestamp = time?.dateTime && new Date(time.dateTime);
    const date = timestamp && !Number.isNaN(timestamp.valueOf())
      ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(timestamp) + " UTC"
      : time?.innerText.trim() ?? link?.innerText.trim() ?? "";
    const url = link?.href ?? "";
    const avatar = elements('img[src*="/profile_images/"]')[0];
    const text = elements(textSelector)[0];
    const truncated = elements(moreSelector).length > 0 ||
      [...(text?.querySelectorAll("a, span[role=link]") ?? [])].some(link => /^show more$/i.test(link.textContent.trim()));
    const media = new Map();
    const mediaElements = elements('[data-testid="tweetPhoto"] img, img[src*="pbs.twimg.com/media/"], video, img[src*="_video_thumb/"]');
    for (const element of mediaElements) {
      const player = element.closest(playerSelector);
      const thumb = player?.querySelector('img[src*="_video_thumb/"]');
      const source = element.matches("video") ? element.poster || thumb?.currentSrc || thumb?.src || "" : element.currentSrc || element.src;
      if (!source && !element.matches("video")) continue;
      if (/\/profile_images\/|\/emoji\//.test(source)) continue;
      const video = element.matches("video") || /\/video_thumb\/|_video_thumb\//.test(source);
      const key = source ? new URL(source, location.href).pathname : element;
      const previous = media.get(key);
      const sources = element.matches("video")
        ? [element.currentSrc, element.src, ...[...element.querySelectorAll("source")].map(item => item.src)]
          .filter(url => url?.startsWith("https://")).slice(0, 4)
        : previous?.sources ?? [];
      const gif = /\/tweet_video_thumb\//.test(source) || Boolean(element.closest('[data-testid="tweetGif"]')) ||
        sources.some(url => url.startsWith("https://video.twimg.com/tweet_video/"));
      const currentConfig = video && !gif && !previous?.config?.blocked ? playerConfig(element, source) : null;
      media.set(key, {
        url: source, kind: gif ? "gif" : video ? "video" : "photo", sources,
        config: currentConfig?.blocked === true || currentConfig?.variants?.length ? currentConfig : previous?.config,
      });
      if (media.size === 4) break;
    }
    if (![...media.values()].some(item => item.kind !== "photo") && media.size < 4) {
      const player = elements(playerSelector)[0];
      if (player) media.set("unloaded-video", {
        url: "", kind: player.closest('[data-testid="tweetGif"]') ? "gif" : "video", sources: [],
      });
    }
    const actionMetrics = [
      [replySelector, "replies"], ['[data-testid="retweet"], [data-testid="unretweet"], [data-engagement-action="retweet"] button', "reposts"],
      ['[data-testid="like"], [data-testid="unlike"], [data-engagement-action="like"] button', "likes"],
      ['[data-testid="bookmark"], [data-testid="removeBookmark"]', "bookmarks"], ['a[href$="/analytics"]', "views"],
    ];
    const metrics = [];
    for (const [selector, label] of actionMetrics) {
      const element = elements(selector)[0];
      const value = element?.innerText.trim().match(/^\d[\d.,]*[KMB]?$/i)?.[0] ??
        element?.getAttribute("aria-label")?.match(/^\d[\d.,]*[KMB]?(?=\s)/i)?.[0];
      if (value) metrics.push(`${value} ${label}`);
    }
    return {
      url,
      name: displayName,
      handle,
      text: plainText(text).replace(/\s*Show more\s*$/i, truncated ? "" : "$&").trim(),
      truncated,
      rtl: text && getComputedStyle(text).direction === "rtl",
      date,
      avatar: avatar?.currentSrc || avatar?.src || "",
      verified: Boolean(nameBox?.querySelector('[data-testid="icon-verified"], [aria-label="Verified account"]')),
      media: [...media.values()],
      metrics,
    };
  }

  function pageColor(node) {
    return getComputedStyle(node).backgroundColor.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/)?.slice(1).map(Number);
  }

  function capturePost(article) {
    let rgb = pageColor(document.body) ?? pageColor(document.documentElement);
    for (let node = article; node && !rgb; node = node.parentElement) rgb = pageColor(node);
    const mode = !rgb || rgb[0] > 128 ? "light" : rgb[2] > 20 ? "dim" : "dark";
    const background = rgb ? `#${rgb.map(channel => channel.toString(16).padStart(2, "0")).join("")}` : undefined;
    const post = owningPost(article, article);
    const quoted = [...article.querySelectorAll(quoteSelector)].find(node =>
      node.parentElement?.closest(postSelector) === article && node.querySelector(authorSelector));
    const quote = quoted ? owningPost(quoted, article) : null;
    const resources = [];
    if ([...(post.media ?? []), ...(quote?.media ?? [])].some(item => item.kind !== "photo")) {
      const entries = performance.getEntriesByType("resource");
      for (let index = entries.length - 1; index >= 0 && resources.length < 128; index--) {
        const { name } = entries[index];
        if (name.startsWith("https://video.twimg.com/") && /\.(?:mp4|m3u8)(?:\?|$)/i.test(name)) resources.push(name);
      }
    }
    return { ...post, mode, background, resources, quote: quote ? { ...quote, mode, background, resources } : null };
  }

  function postId(url) {
    if (typeof url !== "string" || !url.trim()) return undefined;
    try {
      const parsed = new URL(url, location.href);
      const host = /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/;
      return parsed.protocol === "https:" && host.test(parsed.hostname)
        ? parsed.pathname.match(/^\/(?:i\/web|[\w]{1,15})\/status\/([1-9]\d{0,19})(?:\/|$)/)?.[1] : undefined;
    } catch {
      return undefined;
    }
  }

  function readCurrent(id) {
    const candidates = [...document.querySelectorAll(postSelector)].filter(root =>
      !root.parentElement?.closest(postSelector) && root.querySelector(authorSelector));
    for (const root of candidates) {
      if (postId(permalink(root)?.href) !== id) continue;
      const snapshot = capturePost(root);
      if (snapshot.name || snapshot.handle) return snapshot;
    }
    const owner = location.pathname.match(/^\/([a-z0-9_]{1,15})\/status\//i)?.[1];
    if (postId(location.href) !== id || !owner || owner === "i" || !candidates[0]) return null;
    const first = capturePost(candidates[0]);
    if (postId(first.url) || first.handle.toLowerCase() !== `@${owner.toLowerCase()}`) return null;
    return { ...first, url: location.href };
  }

  return { postSelector, authorSelector, textSelector, motionSelector, replySelector, playerConfig, capturePost, readCurrent };
})();
