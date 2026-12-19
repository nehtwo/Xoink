// Chrome serializes this function for one execution in the tab's isolated world.
export function scanXPage() {
  const origin = /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/;
  if (!origin.test(location.origin)) return null;

  const posts = new Map();
  const viewportHeight = document.documentElement.clientHeight;
  const viewportWidth = document.documentElement.clientWidth;
  const statusId = url => url.pathname.match(/^\/(?:i\/web|[\w]{1,15})\/status\/([1-9][0-9]{0,19})(?:\/|$)/)?.[1];
  const currentId = statusId(location);
  const articles = document.querySelectorAll('article[data-testid="tweet"], article[role="article"]');

  for (const article of articles) {
    const time = [...article.querySelectorAll('a[href*="/status/"] time')].find(element =>
      element.closest("article") === article && !element.closest('[data-testid="quoteTweet"], [role="link"]'));
    const link = time?.closest("a");
    if (!link) continue;
    const url = new URL(link.href);
    const id = statusId(url);
    if (!id || !origin.test(url.origin)) continue;

    const bounds = article.getBoundingClientRect();
    const visible = bounds.bottom > 0 && bounds.top < viewportHeight
      && bounds.right > 0 && bounds.left < viewportWidth && bounds.height > 0;
    if (!visible && id !== currentId) continue;

    const nodes = article.querySelectorAll('video, [data-testid="videoPlayer"], [data-testid="videoComponent"]');
    const players = [];
    const visited = new Set();
    for (const node of nodes) {
      if (node.closest("article") !== article || node.closest('[data-testid="quoteTweet"], [role="link"]')) continue;
      const video = node.matches("video") ? node : node.querySelector("video");
      const player = video ?? node.closest('[data-testid="videoPlayer"]') ?? node;
      if (visited.has(player)) continue;
      visited.add(player);
      const container = player.closest('[data-testid="videoComponent"], [data-testid="videoPlayer"]') ?? player;
      const img = container.querySelector('img[src*="_thumb/"]');
      const poster = video?.poster || img?.currentSrc || img?.src || "";
      const urls = [...new Set([
        video?.currentSrc, video?.src,
        ...[...(video?.querySelectorAll("source") ?? [])].map(source => source.src),
      ])].filter(value => value?.startsWith("https://")).slice(0, 8);
      const config = globalThis.xoinkPosts?.playerConfig(video ?? img, poster);
      players.push({ poster, urls, config });
      if (players.length === 4) break;
    }
    if (!players.length) continue;

    const author = url.pathname.split("/")[1];
    posts.set(id, {
      id, url: link.href, players,
      label: /^[a-z0-9_]{1,15}$/i.test(author) && author !== "i" ? `@${author}` : "Post",
    });
    if (posts.size >= 8 && (!currentId || posts.has(currentId))) break;
  }

  const detail = currentId && globalThis.xoinkPosts?.readCurrent(currentId);
  const detailPlayers = detail?.media.filter(item => item.kind !== "photo")
    .map(({ url: poster, sources: urls, config }) => ({ poster, urls, config }));
  if (detailPlayers?.length) {
    posts.set(currentId, {
      id: currentId, url: detail.url, label: detail.handle || "Post", players: detailPlayers,
    });
  }

  const resources = [];
  const entries = performance.getEntriesByType("resource");
  for (let index = entries.length - 1; index >= 0 && resources.length < 128; index--) {
    const { name } = entries[index];
    if (name.startsWith("https://video.twimg.com/") && /\.(?:mp4|m3u8)(?:\?|$)/i.test(name)) resources.push(name);
  }
  const nearby = [...posts.values()].filter(post => post.id !== currentId).slice(0, 7);
  return { posts: posts.has(currentId) ? [posts.get(currentId), ...nearby] : nearby, resources };
}
