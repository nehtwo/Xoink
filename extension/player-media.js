import { matchingPosterMedia, readPageMedia } from "./media.js";

export function pickPlayerMedia(embed, hit) {
  const { player, resources = [], onlyPlayer } = hit;
  if (player.config?.blocked === true) return null;
  const [direct] = readPageMedia({
    players: [player],
    resources,
  });
  const posterKey = matchingPosterMedia(player.poster)?.key;
  if (embed.excluded?.has(posterKey) || embed.excluded?.has(direct?.key)) return null;
  const index = embed.items.findIndex(item => item.key === (posterKey ?? direct?.key));
  if (index !== -1) {
    const item = embed.items[index];
    const playlist = direct?.key === item.key && (direct.playlist || (direct.format === "m3u8" && direct.url));
    return { item: item.playlist || !playlist ? item : { ...item, playlist }, index: index + 1 };
  }
  if (!posterKey && onlyPlayer && embed.state === "ready" && !embed.excluded?.size && embed.items.length === 1) {
    return { item: embed.items[0], index: 1 };
  }
  if (direct && !embed.items.length && !embed.excluded?.size) return { item: direct, index: 1 };
  return null;
}
