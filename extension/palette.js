export const palettes = {
  monochrome: { name: "MONOCHROME", base: "#000000", dither: "#AAAAAA", highlight: "#FFFFFF" },
  blue: { name: "BLUE SCREEN", base: "#0000AA", dither: "#AAAAAA", highlight: "#FFFFFF" },
  terminal: { name: "TERMINAL", base: "#001100", dither: "#22CC44", highlight: "#CCFFCC" },
  radiation: { name: "RADIATION", base: "#171200", dither: "#E6B800", highlight: "#FFF0A6" },
  paper: { name: "PAPER", base: "#F4F1E8", dither: "#666666", highlight: "#000000" },
};

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function inkAt(x, y, tone) {
  return tone > (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
}
