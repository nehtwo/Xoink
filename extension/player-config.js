(() => {
  // X supplies media variants to its player before the player requests a stream.
  // Read only the selected attachment's configuration from the page's React tree.
  const fields = [
    "tweet", "legacy", "extended_entities", "extendedEntities", "entities", "media", "mediaDetails",
    "mediaEntity", "mediaItem", "entity", "video", "videoInfo", "video_info", "videoConfig",
    "playerConfig", "playbackConfig", "videoVariants", "variants", "sources", "source",
  ];
  const posterPath = /^\/(ext_tw_video|amplify_video)_thumb\/(\d+)\//;

  function configFor(node, rawPoster) {
    const poster = new URL(rawPoster);
    const match = poster.origin === "https://pbs.twimg.com" && poster.pathname.match(posterPath);
    if (!match) return null;
    const prefix = `/${match[1]}/${match[2]}/`;
    const variants = new Map();
    const visited = new Set();
    let blocked = false;

    function read(value, depth, denied = false) {
      if (!value || typeof value !== "object" || depth > 7 || visited.size >= 192 || visited.has(value)) return;
      visited.add(value);
      if (Array.isArray(value)) {
        for (const entry of value.slice(0, 24)) read(entry, depth + 1, denied);
        return;
      }
      denied ||= value.allow_download === false || value.allowDownload === false ||
        value.allow_download_status?.allow_download === false;
      const raw = value.url ?? value.src;
      if (typeof raw === "string" && raw.length <= 4096 && raw.startsWith(`https://video.twimg.com${prefix}`)) {
        const url = new URL(raw);
        if (url.pathname.startsWith(prefix) && /\.(?:mp4|m3u8)$/i.test(url.pathname)) {
          blocked ||= denied;
          const bitrate = value.bitrate ?? value.bit_rate;
          if (variants.size < 24) variants.set(url.href, { url: url.href, bitrate: Number.isFinite(bitrate) ? bitrate : 0 });
        }
      }
      const image = value.media_url_https ?? value.mediaUrlHttps ?? value.poster;
      if (denied && typeof image === "string") {
        blocked ||= image.split(/[?#]/, 1)[0] === poster.origin + poster.pathname;
      }
      for (const field of fields) read(value[field], depth + 1, denied);
    }

    const fiberKey = Object.keys(node).find(key => key.startsWith("__reactFiber$"));
    const boundary = node.closest('article, [data-testid="tweet"], [data-testid="quoteTweet"]');
    for (let fiber = node[fiberKey], depth = 0; fiber && depth < 64; fiber = fiber.return, depth++) {
      read(fiber.memoizedProps, 0);
      if (fiber.stateNode === boundary) break;
    }
    return { variants: [...variants.values()], blocked };
  }

  document.addEventListener("xoink:read-player-config", event => {
    const node = event.target;
    if (!(node instanceof Element) || !node.matches('video, img[src*="_video_thumb/"]')) return;
    try {
      const detail = JSON.stringify(configFor(node, event.detail));
      node.dispatchEvent(new CustomEvent("xoink:player-config", { detail }));
    } catch {
      // The page may unload or change its player while an export is requested.
    }
  }, true);
})();
