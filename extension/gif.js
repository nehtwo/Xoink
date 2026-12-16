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

function paletteWithGrays() {
  const colors = new Uint8Array(768);
  for (let index = 0; index < 216; index++) {
    const offset = (index + 1) * 3;
    colors[offset] = Math.floor(index / 36) * 51;
    colors[offset + 1] = Math.floor(index / 6) % 6 * 51;
    colors[offset + 2] = index % 6 * 51;
  }
  for (let index = 0; index < 39; index++) {
    const offset = (217 + index) * 3;
    colors.fill(Math.round(index * 255 / 38), offset, offset + 3);
  }
  return colors;
}

function colorWithGrays(r, g, b) {
  if (Math.max(r, g, b) - Math.min(r, g, b) <= 16) return 217 + Math.round((r + g + b) * 38 / 765);
  return 1 + Math.round(r / 51) * 36 + Math.round(g / 51) * 6 + Math.round(b / 51);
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

function adaptivePalette(rgba, indices, colorLimit) {
  // Count the frame's colors in 5-bit bins and keep their original channel sums.
  const histogram = new Uint32Array(32768 * 4);
  const colors = [];
  for (let offset = 0; offset < rgba.length; offset += 4) {
    const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2];
    const color = ((r & 248) << 7) | ((g & 248) << 2) | (b >> 3);
    const bin = 4 * color;
    if (histogram[bin]++ === 0) colors.push(color);
    histogram[bin + 1] += r;
    histogram[bin + 2] += g;
    histogram[bin + 3] += b;
  }
  const boxes = [colorBox(colors, histogram)];
  while (boxes.length < colorLimit) {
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
  const palette = new Uint8Array(768);
  const lookup = new Uint8Array(32768);
  for (const [index, { colors, pixels }] of boxes.entries()) {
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
  for (let i = 0, offset = 0; i < indices.length; i++, offset += 4) {
    const color = ((rgba[offset] & 248) << 7) | ((rgba[offset + 1] & 248) << 2) | (rgba[offset + 2] >> 3);
    indices[i] = lookup[color];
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
  constructor(width, height, { transparent = false, preserveGrays = false, background, adaptive = false, colorLimit = 256 } = {}) {
    if (![width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 1600) || width * height > 1200000) {
      throw new RangeError("GIF dimensions exceed the supported canvas size.");
    }
    this.width = width;
    this.height = height;
    this.indices = new Uint8Array(width * height);
    this.transparent = transparent;
    this.preserveGrays = preserveGrays;
    this.adaptive = adaptive && !transparent && !preserveGrays;
    this.colorLimit = colorLimit;
    const palette = preserveGrays ? paletteWithGrays() : globalPalette();
    if (transparent && !preserveGrays) palette[5] = 0; // Index 0 is transparent and index 1 provides opaque black.
    if (preserveGrays && /^#[0-9a-f]{6}$/i.test(background)) {
      const rgb = Number.parseInt(background.slice(1), 16);
      const channels = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
      const offset = colorWithGrays(...channels) * 3;
      if (channels.some((channel, index) => palette[offset + index] !== channel)) {
        // Index 217 also encodes black, leaving index 1 available for the exact card color.
        palette.set(channels, 3);
        this.background = rgb;
      }
    }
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
    const palette = this.adaptive ? adaptivePalette(rgba, indices, this.colorLimit) : null;
    if (!palette) {
      for (let i = 0, j = 0; i < indices.length; i++, j += 4) {
        let color = this.preserveGrays ? colorWithGrays(rgba[j], rgba[j + 1], rgba[j + 2])
          : (rgba[j] & 224) | ((rgba[j + 1] & 224) >> 3) | (rgba[j + 2] >> 6);
        if (this.background !== undefined) {
          if (((rgba[j] << 16) | (rgba[j + 1] << 8) | rgba[j + 2]) === this.background) color = 1;
          else if (color === 1) color = 217;
        }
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
