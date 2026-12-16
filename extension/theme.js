import { inkAt, palettes } from "./palette.js";
import "./wordmark.js";

const themeKey = "xoink-theme";
const themeSelect = document.querySelector("#theme");

function drawBackplate(palette) {
  const canvas = document.querySelector(".illumination");
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  ctx.fillStyle = palette.base;
  ctx.fillRect(0, 0, width, height);
  for (let y = 0; y < height; y++) {
    const rise = Math.min(y / 19, 1);
    const arch = 9 + Math.sqrt(rise) * 39;
    for (let x = 0; x < width; x++) {
      const distance = Math.abs(x - (width - 1) / 2);
      const edge = Math.abs(distance - arch);
      const diamond = Math.abs(distance - 60) + Math.abs(y - (height - 1) / 2);
      const endcap = distance > 48 && (y === 3 || y === height - 4);
      const archRim = edge < 0.7 || (edge > 2.2 && edge < 3.2);
      const stone = distance > arch && (x + y * 2) % 7 !== 0;
      const tone = archRim ? 0.94 : diamond > 5 && diamond < 8 ? 0.88 : endcap ? 0.48 : stone ? 0.20 : 0;
      if (!inkAt(x, y, tone)) continue;
      ctx.fillStyle = (diamond < 7 || (edge < 0.7 && y < 3)) ? palette.highlight : palette.dither;
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

function drawRollers(palette) {
  const curl = [
    "..#######",
    ".##oooo##",
    "##o####..",
    "#o##.....",
    "#o#......",
    "#o##.....",
    "##o####..",
    ".##oooo##",
    "..#######",
  ];
  for (const canvas of document.querySelectorAll(".roller")) {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    curl.forEach((row, y) => [...row].forEach((cell, x) => {
      if (cell === ".") return;
      ctx.fillStyle = cell === "o" && inkAt(x, y, 0.5) ? palette.dither : palette.highlight;
      ctx.fillRect(x, y, 1, 1);
    }));
  }
}

function showTheme(key) {
  const selected = Object.hasOwn(palettes, key) ? key : "monochrome";
  const palette = palettes[selected];
  for (const role of ["base", "dither", "highlight"]) document.documentElement.style.setProperty(`--${role}`, palette[role]);
  if (themeSelect) themeSelect.value = selected;
  drawBackplate(palette);
  globalThis.drawXoinkWordmark(document.querySelector(".wordmark"), palette);
  drawRollers(palette);
  return palette;
}

function syncWordmarkColors({ base, highlight }) {
  void chrome.storage.local.set({ xoinkWordmarkColors: { base, highlight } }).catch(() => {});
}

if (themeSelect) {
  themeSelect.replaceChildren(...Object.entries(palettes).map(([key, palette]) => new Option(palette.name, key)));
  themeSelect.addEventListener("change", () => {
    const key = themeSelect.value;
    syncWordmarkColors(showTheme(key));
    try { localStorage.setItem(themeKey, key); } catch {}
  });
}

window.addEventListener("storage", event => {
  if (event.key === themeKey) showTheme(event.newValue);
});

let saved;
try { saved = localStorage.getItem(themeKey); } catch {}
syncWordmarkColors(showTheme(saved));
