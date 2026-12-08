/**
 * Generates ChrisFM hardware-radio desktop icons:
 *   - electron/icon.png (256x256 RGBA PNG)
 *   - electron/icon.ico (multi-size Windows ICO: 16, 24, 32, 48, 64, 128, 256)
 *
 * Pure Node.js (zero external dependencies) with 4x supersampling anti-aliasing.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = __dirname;
const PNG_PATH = path.join(OUT_DIR, 'icon.png');
const ICO_PATH = path.join(OUT_DIR, 'icon.ico');

function clamp(v, lo = 0, hi = 1) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Signed distance to a rounded box centered at (cx, cy) with half-extents (hx, hy) and corner radius r
function sdRoundedBox(px, py, cx, cy, hx, hy, r) {
  const dx = Math.abs(px - cx) - (hx - r);
  const dy = Math.abs(py - cy) - (hy - r);
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inDist = Math.min(Math.max(dx, dy), 0);
  return outDist + inDist - r;
}

// Signed distance to a vertical capsule / pill centered at (cx, cy) with half-width hw and half-height hh
function sdPill(px, py, cx, cy, hw, hh) {
  const r = hw;
  const segHalf = Math.max(0, hh - r);
  const dy = clamp(py - cy, -segHalf, segHalf);
  return Math.hypot(px - cx, py - (cy + dy)) - r;
}

// Porter-Duff source-over alpha blend onto premultiplied or straight RGBA pixel
function blend(dst, idx, r, g, b, a) {
  if (a <= 0) return;
  const sa = clamp(a, 0, 1);
  const da = dst[idx + 3];
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  dst[idx] = (r * sa + dst[idx] * da * (1 - sa)) / outA;
  dst[idx + 1] = (g * sa + dst[idx + 1] * da * (1 - sa)) / outA;
  dst[idx + 2] = (b * sa + dst[idx + 2] * da * (1 - sa)) / outA;
  dst[idx + 3] = outA;
}

// Additive light glow clamped to chassis alpha
function addGlow(dst, idx, r, g, b, intensity, maskAlpha) {
  if (intensity <= 0 || maskAlpha <= 0) return;
  const k = intensity * maskAlpha;
  dst[idx] = clamp(dst[idx] + r * k, 0, 1);
  dst[idx + 1] = clamp(dst[idx + 1] + g * k, 0, 1);
  dst[idx + 2] = clamp(dst[idx + 2] + b * k, 0, 1);
}

/**
 * Renders the ChrisFM hardware-radio icon at `size x size` RGBA (Uint8Array).
 * Adapts micro-details cleanly for tiny tray sizes (16/24px) vs hero sizes (48-256px).
 */
function renderIcon(size) {
  const ss = size <= 32 ? 4 : size <= 64 ? 3 : 2;
  const W = size * ss;
  const H = size * ss;
  const buf = new Float32Array(W * H * 4);
  const isSmall = size <= 24;

  // Normalized coordinate space: [-1, 1] x [-1, 1]
  // Outer rounded obsidian chassis
  const chassisHalf = 0.90;
  const chassisRadius = 0.24;

  // 5-bar waveform specification (normalized coordinates)
  // Balanced musical equalizer silhouette with organic asymmetry
  const barXs = [-0.46, -0.23, 0.0, 0.23, 0.46];
  const barHalfHeights = isSmall
    ? [0.22, 0.42, 0.56, 0.46, 0.26]
    : [0.19, 0.37, 0.50, 0.40, 0.23];
  const barHalfWidth = isSmall ? 0.082 : 0.068;
  const barCenterY = isSmall ? 0.0 : -0.04;

  // Subtle tuner dot-matrix scale below waveform (omitted at 16px so silhouette stays crisp)
  const showMicroDetails = size >= 32;
  const showPerforations = size >= 48;

  // Pixel edge feathering in normalized units
  const pxStep = 2.0 / W;

  for (let y = 0; y < H; y++) {
    const ny = ((y + 0.5) / H) * 2 - 1;
    for (let x = 0; x < W; x++) {
      const nx = ((x + 0.5) / W) * 2 - 1;
      const idx = (y * W + x) * 4;

      // 1. Outer obsidian rounded square chassis
      const dChassis = sdRoundedBox(nx, ny, 0, 0, chassisHalf, chassisHalf, chassisRadius);
      const chassisAlpha = 1 - smoothstep(-pxStep * 1.1, pxStep * 1.1, dChassis);
      if (chassisAlpha <= 0.001) continue;

      // Subtle vertical matte hardware gradient (#0B0D14 top -> #050609 bottom)
      const gradT = clamp((ny + chassisHalf) / (2 * chassisHalf), 0, 1);
      const baseR = (13 * (1 - gradT) + 5 * gradT) / 255;
      const baseG = (16 * (1 - gradT) + 7 * gradT) / 255;
      const baseB = (24 * (1 - gradT) + 11 * gradT) / 255;
      blend(buf, idx, baseR, baseG, baseB, chassisAlpha);

      // Faint violet studio halo near upper-left corner (echoing ChrisFM console)
      const dViolet = Math.hypot(nx + 0.48, ny + 0.56);
      const violetGlow = Math.exp(-dViolet * dViolet * 2.6) * 0.14;
      addGlow(buf, idx, 139 / 255, 92 / 255, 246 / 255, violetGlow, chassisAlpha);

      // Ambient emerald acoustic glow centered behind the 5-bar waveform
      const dCenter = Math.hypot(nx * 0.95, (ny - barCenterY) * 1.05);
      const ambientEmerald = Math.exp(-dCenter * dCenter * 3.0) * 0.20;
      addGlow(buf, idx, 16 / 255, 185 / 255, 129 / 255, ambientEmerald, chassisAlpha);

      // 2. Inner recessed bezel / hardware seam
      if (showMicroDetails) {
        const dInner = sdRoundedBox(nx, ny, 0, 0, chassisHalf - 0.06, chassisHalf - 0.06, chassisRadius - 0.04);
        const bezelStroke = Math.exp(-Math.pow(dInner / (pxStep * 1.8), 2)) * 0.16;
        // Slightly brighter along top bevel, darker along bottom
        const topLight = clamp(0.65 - ny * 0.55, 0.15, 1.0);
        blend(buf, idx, 0.85, 0.92, 0.98, bezelStroke * topLight * chassisAlpha);
      }

      // 3. Perforated micro-dot hardware grille (Braun / Nothing faceplate)
      if (showPerforations && dChassis < -0.10) {
        const spacing = 0.145;
        const gx = Math.round(nx / spacing) * spacing;
        const gy = Math.round(ny / spacing) * spacing;
        if (Math.abs(gx) <= 0.74 && Math.abs(gy) <= 0.74) {
          const dDot = Math.hypot(nx - gx, ny - gy);
          const dotRadius = 0.017;
          const dotAlpha = 1 - smoothstep(dotRadius - pxStep * 1.2, dotRadius + pxStep * 1.2, dDot);
          if (dotAlpha > 0) {
            // Recessed matte pit with faint slate rim
            blend(buf, idx, 0.01, 0.015, 0.025, dotAlpha * 0.75 * chassisAlpha);
            // Tiny catchlight on lower edge of dot
            const dCatch = Math.hypot(nx - gx, ny - (gy + 0.008));
            const catchA = (1 - smoothstep(dotRadius * 0.7, dotRadius * 1.15, dCatch)) * 0.07;
            blend(buf, idx, 0.7, 0.8, 0.9, catchA * chassisAlpha);
          }
        }
      }

      // 4. Outer metallic chamfer border (top specular + subtle slate edge)
      const borderWidth = isSmall ? 0.055 : 0.032;
      const borderBand =
        smoothstep(-borderWidth - pxStep, -borderWidth + pxStep, dChassis) *
        (1 - smoothstep(-pxStep, pxStep, dChassis));
      if (borderBand > 0.001) {
        const spec = clamp(0.55 - ny * 0.45, 0.18, 0.95);
        blend(buf, idx, 0.45 * spec + 0.08, 0.52 * spec + 0.10, 0.62 * spec + 0.14, borderBand * 0.55);
      }

      // 5. Status LED dot (top-right ON-AIR micro indicator)
      if (showMicroDetails) {
        const ledX = 0.60;
        const ledY = -0.60;
        const dLed = Math.hypot(nx - ledX, ny - ledY);
        const ledGlow = Math.exp(-(dLed * dLed) / 0.009) * 0.45;
        addGlow(buf, idx, 52 / 255, 211 / 255, 153 / 255, ledGlow, chassisAlpha);
        const ledCore = 1 - smoothstep(0.036 - pxStep, 0.036 + pxStep, dLed);
        if (ledCore > 0) {
          blend(buf, idx, 167 / 255, 243 / 255, 208 / 255, ledCore * chassisAlpha);
        }
      }

      // 6. FM Dot-Matrix Tuner Scale along bottom (9 micro-dots + illuminated mint needle)
      if (showMicroDetails) {
        const scaleY = 0.61;
        for (let i = -4; i <= 4; i++) {
          const sx = i * 0.125;
          const isNeedle = i === 1;
          const dTick = Math.hypot(nx - sx, ny - scaleY);
          if (isNeedle) {
            const needleGlow = Math.exp(-(dTick * dTick) / 0.0065) * 0.48;
            addGlow(buf, idx, 52 / 255, 211 / 255, 153 / 255, needleGlow, chassisAlpha);
            const core = 1 - smoothstep(0.030 - pxStep, 0.030 + pxStep, dTick);
            if (core > 0) {
              blend(buf, idx, 167 / 255, 243 / 255, 208 / 255, core * chassisAlpha);
            }
          } else {
            const dotR = i % 2 === 0 ? 0.022 : 0.015;
            const dotA = 1 - smoothstep(dotR - pxStep, dotR + pxStep, dTick);
            if (dotA > 0) {
              blend(buf, idx, 0.42, 0.48, 0.56, dotA * 0.45 * chassisAlpha);
            }
          }
        }
      }

      // 7. Hero Glowing Emerald 5-Bar Waveform
      let minBarDist = 1e9;
      for (let i = 0; i < 5; i++) {
        const d = sdPill(nx, ny, barXs[i], barCenterY, barHalfWidth, barHalfHeights[i]);
        if (d < minBarDist) minBarDist = d;
      }

      // Layered emerald bloom around the 5 bars (continuous decay, zero ring cutoff)
      const clampedBarDist = Math.max(minBarDist, 0);
      const tightGlow = Math.exp(-clampedBarDist * 13.5) * 0.44;
      const wideGlow = Math.exp(-clampedBarDist * 5.8) * 0.16;
      addGlow(buf, idx, 16 / 255, 210 / 255, 145 / 255, tightGlow + wideGlow, chassisAlpha);

      // Crisp illuminated bar body
      const barAlpha = 1 - smoothstep(-pxStep * 1.15, pxStep * 1.15, minBarDist);
      if (barAlpha > 0.001) {
        // Vertical LED luminance gradient: bright mint core at top-center, rich emerald body
        const vGrad = clamp((ny - (barCenterY - 0.50)) / 1.0, 0, 1);
        const r = (134 * (1 - vGrad) + 12 * vGrad) / 255;
        const g = (247 * (1 - vGrad) + 178 * vGrad) / 255;
        const b = (205 * (1 - vGrad) + 124 * vGrad) / 255;
        blend(buf, idx, r, g, b, barAlpha * chassisAlpha);

        // Subtle inner core hot-spot inside each bar
        const coreAlpha = 1 - smoothstep(-barHalfWidth * 0.62, -barHalfWidth * 0.15, minBarDist);
        if (coreAlpha > 0) {
          blend(buf, idx, 0.82, 1.0, 0.93, coreAlpha * 0.38 * barAlpha * chassisAlpha);
        }
      }
    }
  }

  // Box-downsample supersampled float buffer to final RGBA Uint8Array
  const out = Buffer.alloc(size * size * 4);
  const invSamples = 1 / (ss * ss);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const si = ((y * ss + sy) * W + (x * ss + sx)) * 4;
          const sa = buf[si + 3];
          // Premultiplied accumulation for clean alpha edge filtering
          r += buf[si] * sa;
          g += buf[si + 1] * sa;
          b += buf[si + 2] * sa;
          a += sa;
        }
      }
      const outA = a * invSamples;
      const di = (y * size + x) * 4;
      if (outA > 1e-5) {
        out[di] = Math.round(clamp(r / a, 0, 1) * 255);
        out[di + 1] = Math.round(clamp(g / a, 0, 1) * 255);
        out[di + 2] = Math.round(clamp(b / a, 0, 1) * 255);
        out[di + 3] = Math.round(clamp(outA, 0, 1) * 255);
      }
    }
  }

  return out;
}

// --- Minimal standard PNG encoder ---

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Standard Windows ICO encoder (32-bit BGRA DIB for <=128, PNG for 256) ---

function encodeIcoDib(size, rgba) {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowStride = Math.ceil(size / 32) * 4;
  const andSize = andRowStride * size;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8); // doubled height includes AND mask
  buf.writeUInt16LE(1, 12); // planes
  buf.writeUInt16LE(32, 14); // bpp
  buf.writeUInt32LE(0, 16); // BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20);

  // Bottom-up BGRA pixel data
  let offset = headerSize;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const si = (y * size + x) * 4;
      buf[offset++] = rgba[si + 2]; // B
      buf[offset++] = rgba[si + 1]; // G
      buf[offset++] = rgba[si]; // R
      buf[offset++] = rgba[si + 3]; // A
    }
  }

  // Bottom-up 1-bit AND mask (1 = transparent, 0 = opaque)
  const andBase = headerSize + xorSize;
  for (let y = size - 1; y >= 0; y--) {
    const rowStart = andBase + (size - 1 - y) * andRowStride;
    for (let x = 0; x < size; x++) {
      const a = rgba[(y * size + x) * 4 + 3];
      if (a < 16) {
        buf[rowStart + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return buf;
}

function encodeIco(frames) {
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  const payloads = [];
  let dataOffset = 6 + count * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(dataOffset, 12);

    dirEntries.push(entry);
    payloads.push(frame.data);
    dataOffset += frame.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

function main() {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = [];
  let png256 = null;

  for (const size of sizes) {
    const rgba = renderIcon(size);
    if (size === 256) {
      png256 = encodePng(size, size, rgba);
      frames.push({ size, data: png256 });
    } else {
      frames.push({ size, data: encodeIcoDib(size, rgba) });
    }
  }

  fs.writeFileSync(PNG_PATH, png256);
  fs.writeFileSync(ICO_PATH, encodeIco(frames));

  console.log(
    `[build-icon] Generated ${path.relative(process.cwd(), PNG_PATH)} (${png256.length} bytes) and ${path.relative(process.cwd(), ICO_PATH)} (${fs.statSync(ICO_PATH).size} bytes, sizes: ${sizes.join(',')})`
  );
}

main();
