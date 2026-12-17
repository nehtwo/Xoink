const CLEAR = 256;
const END = 257;
const text = new TextEncoder();

function word(value) {
  return [value & 255, value >> 8];
}

function globalPalette() {
  const colors = new Uint8Array(768);
  for (let index = 0; index < 256; index++) {
    colors[index * 3] = Math.round((index >> 5) * 255 / 7);
    colors[index * 3 + 1] = Math.round(((index >> 2) & 7) * 255 / 7);
    colors[index * 3 + 2] = (index & 3) * 85;
  }
  return colors;
}

function colorBin(r, g, b) {
  return ((r & 248) << 7) | ((g & 248) << 2) | (b >> 3);
}

function colorBox(colors, histogram) {
  const min = [31, 31, 31];
  const max = [0, 0, 0];
  const shifts = [10, 5, 0];
  let pixels = 0;
  for (const color of colors) {
    pixels += histogram[color * 4];
    for (let channel = 0; channel < 3; channel++) {
      const value = (color >> shifts[channel]) & 31;
      min[channel] = Math.min(min[channel], value);
      max[channel] = Math.max(max[channel], value);
    }
  }
  const ranges = max.map((value, channel) => (value - min[channel]) * (channel === 1 ? 1.2 : 1));
  const range = Math.max(...ranges);
  return { colors, pixels, shift: shifts[ranges.indexOf(range)], score: range * Math.sqrt(pixels) };
}

function nearestColor(red, green, blue, palette, start, end) {
  let nearest = start;
  let best = Infinity;
  for (let index = start; index < end; index++) {
    const offset = index * 3;
    const distance = (red - palette[offset]) ** 2 + 2 * (green - palette[offset + 1]) ** 2 + (blue - palette[offset + 2]) ** 2;
    if (distance < best) {
      best = distance;
      nearest = index;
    }
  }
  return nearest;
}

function exactPalette(rgba, indices, colorLimit) {
  const palette = new Uint8Array(768);
  const colors = new Map();
  for (let index = 0, offset = 0; index < indices.length; index++, offset += 4) {
    const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2];
    const rgb = (r << 16) | (g << 8) | b;
    let color = colors.get(rgb);
    if (color === undefined) {
      if (colors.size === colorLimit) return null;
      color = colors.size;
      colors.set(rgb, color);
      palette.set([r, g, b], color * 3);
    }
    indices[index] = color;
  }
  return palette;
}

function refinePalette(colors, histogram, palette, lookup, start, end) {
  // Give each occupied bin a closer swatch, then recenter each swatch on its assigned pixels.
  const totals = new Uint32Array(256 * 4);
  for (const bin of colors) {
    const offset = bin * 4;
    const count = histogram[offset];
    const red = histogram[offset + 1];
    const green = histogram[offset + 2];
    const blue = histogram[offset + 3];
    const index = nearestColor(red / count, green / count, blue / count, palette, start, end);
    lookup[bin] = index;
    totals[index * 4] += count;
    totals[index * 4 + 1] += red;
    totals[index * 4 + 2] += green;
    totals[index * 4 + 3] += blue;
  }
  for (let index = start; index < end; index++) {
    const count = totals[index * 4];
    if (!count) continue;
    for (let channel = 0; channel < 3; channel++) {
      palette[index * 3 + channel] = Math.round(totals[index * 4 + channel + 1] / count);
    }
  }
}

function adaptivePalette(rgba, indices, width, { background, transparent, colorLimit, dither, refine }) {
  if (refine && !transparent && background === undefined) {
    const exact = exactPalette(rgba, indices, colorLimit);
    if (exact) return exact;
  }
  const palette = new Uint8Array(768);
  const firstOpaque = transparent ? 1 : 0;
  const firstAdaptive = firstOpaque + Number(background !== undefined);
  if (background !== undefined) palette.set([background >> 16, (background >> 8) & 255, background & 255], firstOpaque * 3);
  // Count the frame's colors in 5-bit bins and keep their original channel sums.
  const histogram = new Uint32Array(32768 * 4);
  const colors = [];
  for (let offset = 0; offset < rgba.length; offset += 4) {
    const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2];
    if ((transparent && rgba[offset + 3] < 128) || ((r << 16) | (g << 8) | b) === background) continue;
    const color = colorBin(r, g, b);
    const bin = 4 * color;
    if (histogram[bin]++ === 0) colors.push(color);
    histogram[bin + 1] += r;
    histogram[bin + 2] += g;
    histogram[bin + 3] += b;
  }
  const boxes = colors.length ? [colorBox(colors, histogram)] : [];
  while (boxes.length && boxes.length + firstAdaptive < colorLimit) {
    let next = 0;
    for (let i = 1; i < boxes.length; i++) {
      if (boxes[i].score > boxes[next].score) next = i;
    }
    const { colors, pixels, shift, score } = boxes[next];
    if (!score) break;
    colors.sort((a, b) => ((a >> shift) & 31) - ((b >> shift) & 31));
    let middle = 1;
    let count = histogram[colors[0] * 4];
    while (middle < colors.length - 1 && count < pixels / 2) count += histogram[colors[middle++] * 4];
    boxes[next] = colorBox(colors.slice(0, middle), histogram);
    boxes.push(colorBox(colors.slice(middle), histogram));
  }
  const lookup = new Int16Array(32768).fill(-1);
  for (const [box, { colors, pixels }] of boxes.entries()) {
    const index = box + firstAdaptive;
    let red = 0, green = 0, blue = 0;
    for (const color of colors) {
      lookup[color] = index;
      const bin = color * 4;
      red += histogram[bin + 1];
      green += histogram[bin + 2];
      blue += histogram[bin + 3];
    }
    palette.set([Math.round(red / pixels), Math.round(green / pixels), Math.round(blue / pixels)], index * 3);
  }
  const end = firstAdaptive + boxes.length;
  if (refine) refinePalette(colors, histogram, palette, lookup, firstAdaptive, end);
  // Spread bounded quantization error to neighboring pixels. Keep exact backgrounds and holes untouched.
  const errors = dither ? new Float32Array((width + 2) * 3) : null;
  let carryR = 0, carryG = 0, carryB = 0;
  for (let i = 0, offset = 0; i < indices.length; i++, offset += 4) {
    const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2];
    const column = i % width;
    const errorOffset = (column + 1) * 3;
    if (!column) carryR = carryG = carryB = 0;
    if (transparent && rgba[offset + 3] < 128) {
      indices[i] = 0;
    } else if (((r << 16) | (g << 8) | b) === background) {
      indices[i] = firstOpaque;
    } else if (errors) {
      const red = Math.max(0, Math.min(255, r + errors[errorOffset] + carryR));
      const green = Math.max(0, Math.min(255, g + errors[errorOffset + 1] + carryG));
      const blue = Math.max(0, Math.min(255, b + errors[errorOffset + 2] + carryB));
      const bin = colorBin(red, green, blue);
      if (lookup[bin] < 0) {
        lookup[bin] = nearestColor((bin >> 10) * 8 + 4, ((bin >> 5) & 31) * 8 + 4, (bin & 31) * 8 + 4,
          palette, firstAdaptive, end);
      }
      const index = lookup[bin];
      indices[i] = index;
      const paletteOffset = index * 3;
      const er = Math.max(-16, Math.min(16, red - palette[paletteOffset]));
      const eg = Math.max(-16, Math.min(16, green - palette[paletteOffset + 1]));
      const eb = Math.max(-16, Math.min(16, blue - palette[paletteOffset + 2]));
      // Diffuse half the error to the next pixel and half to the next row.
      carryR = errors[errorOffset] = er / 2;
      carryG = errors[errorOffset + 1] = eg / 2;
      carryB = errors[errorOffset + 2] = eb / 2;
      continue;
    } else {
      indices[i] = lookup[colorBin(r, g, b)];
    }
    if (errors) {
      carryR = carryG = carryB = 0;
      errors.fill(0, errorOffset, errorOffset + 3);
    }
  }
  return palette;
}

function compress(pixels) {
  // GIF stores least-significant bits first. The decoder builds its dictionary one code behind.
  const packed = new Uint8Array(Math.ceil((pixels.length * 1.51) + 32));
  const dictionary = new Map();
  let next = 258;
  let width = 9;
  let bits = 0;
  let buffer = 0;
  let length = 0;

  function emit(code) {
    buffer |= code << bits;
    bits += width;
    while (bits >= 8) {
      packed[length++] = buffer & 255;
      buffer >>>= 8;
      bits -= 8;
    }
    if (width < 12 && next === (1 << width)) width++;
  }

  emit(CLEAR);
  let prefix = pixels[0];
  for (let index = 1; index < pixels.length; index++) {
    const symbol = pixels[index];
    const key = (prefix << 8) | symbol;
    const existing = dictionary.get(key);
    if (existing !== undefined) {
      prefix = existing;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dictionary.set(key, next++);
    } else {
      emit(CLEAR);
      dictionary.clear();
      next = 258;
      width = 9;
    }
    prefix = symbol;
  }
  emit(prefix);
  emit(END);
  if (bits > 0) packed[length++] = buffer & 255;

  const blocked = new Uint8Array(length + Math.ceil(length / 255) + 2);
  blocked[0] = 8;
  let offset = 1;
  for (let start = 0; start < length; start += 255) {
    const block = packed.subarray(start, Math.min(start + 255, length));
    blocked[offset++] = block.length;
    blocked.set(block, offset);
    offset += block.length;
  }
  return blocked;
}

export class GifEncoder {
  constructor(width, height, { transparent = false, background, adaptive = false, colorLimit = 256, dither = false, refine = false } = {}) {
    if (![width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 1600) || width * height > 1200000) {
      throw new RangeError("GIF dimensions exceed the supported canvas size.");
    }
    this.width = width;
    this.height = height;
    this.indices = new Uint8Array(width * height);
    this.transparent = transparent;
    this.quantization = adaptive ? {
      background: /^#[0-9a-f]{6}$/i.test(background) ? Number.parseInt(background.slice(1), 16) : undefined,
      transparent,
      colorLimit: Math.min(256, Math.max(3, colorLimit)),
      dither,
      refine,
    } : null;
    const palette = globalPalette();
    if (transparent && !adaptive) palette[5] = 0; // Index 0 is transparent and index 1 provides opaque black.
    this.chunks = [
      text.encode("GIF89a"),
      Uint8Array.of(...word(width), ...word(height), 0xf7, 0, 0),
      palette,
      Uint8Array.of(0x21, 0xff, 11, ...text.encode("NETSCAPE2.0"), 3, 1, 0, 0, 0),
    ];
    this.frames = 0;
  }

  addFrame(rgba, delay, { x = 0, y = 0, width = this.width, height = this.height } = {}) {
    if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 ||
        width < 1 || height < 1 || x + width > this.width || y + height > this.height ||
        rgba.length !== width * height * 4 || !Number.isInteger(delay) || delay < 2 || delay > 65535) {
      throw new RangeError("Invalid frame data or delay.");
    }
    const indices = this.indices.subarray(0, width * height);
    const palette = this.quantization ? adaptivePalette(rgba, indices, width, this.quantization) : null;
    if (!palette) {
      for (let i = 0, j = 0; i < indices.length; i++, j += 4) {
        const color = (rgba[j] & 224) | ((rgba[j + 1] & 224) >> 3) | (rgba[j + 2] >> 6);
        indices[i] = this.transparent ? (rgba[j + 3] < 128 ? 0 : color || 1) : color;
      }
    }
    this.chunks.push(
      Uint8Array.of(0x21, 0xf9, 4, this.transparent ? 5 : 4, ...word(delay), 0, 0),
      Uint8Array.of(0x2c, ...word(x), ...word(y), ...word(width), ...word(height), palette ? 0x87 : 0),
    );
    if (palette) this.chunks.push(palette);
    this.chunks.push(compress(indices));
    this.frames++;
  }

  finish() {
    if (this.frames === 0) throw new Error("The video contains no frames.");
    return new Blob([...this.chunks, Uint8Array.of(0x3b)], { type: "image/gif" });
  }
}
