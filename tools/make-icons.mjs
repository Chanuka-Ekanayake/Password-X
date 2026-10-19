// Generates src/icons/icon{16,48,128}.png: a brass padlock on a transparent
// field, matching the --brass tokens in src/ui/theme.css.
//
// The PNG is written byte by byte (IHDR / IDAT / IEND + CRC32) so the project
// keeps its zero-dependency promise and nobody has to trust a committed binary
// they cannot regenerate. node:zlib does the only hard part, the deflate.
import { deflateSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'icons');
const SIZES = [16, 48, 128];
const SAMPLES = 4; // per axis, so 16 coverage samples per pixel

// --- PNG container ---------------------------------------------------------

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour with alpha
  // bytes 10-12 stay 0: deflate, adaptive filtering, no interlace

  // Every scanline gets filter type 0 (None); the glyph is small enough that
  // a smarter filter would not pay for itself.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Glyph -----------------------------------------------------------------

const BRASS_TOP = [0xf2, 0xc4, 0x5c];
const BRASS_BOTTOM = [0xc8, 0x88, 0x1f];
const SHACKLE = [0xe9, 0xbe, 0x5e];
const KEYHOLE = [0x17, 0x1b, 0x24];

const BODY = { x0: 0.175, y0: 0.44, x1: 0.825, y1: 0.875, r: 0.095 };
const SHACKLE_RING = { cx: 0.5, cy: 0.405, outer: 0.238, inner: 0.148, cut: 0.47 };

function inRoundRect(x, y, { x0, y0, x1, y1, r }) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inShackle(x, y) {
  const { cx, cy, outer, inner, cut } = SHACKLE_RING;
  if (y > cut) return false;
  const d = Math.hypot(x - cx, y - cy);
  return d <= outer && d >= inner;
}

function inKeyhole(x, y, radius) {
  const cx = 0.5;
  const cy = 0.6;
  if (Math.hypot(x - cx, y - cy) <= radius) return true;
  const slotEnd = cy + 0.145;
  if (y < cy || y > slotEnd) return false;
  const t = (y - cy) / (slotEnd - cy);
  return Math.abs(x - cx) <= radius * (0.5 + 0.45 * t);
}

// Returns [r, g, b, a] in 0-255 for a sub-pixel sample, painter order:
// shackle, then body over it, then the keyhole punched into the body.
function sample(x, y, keyholeRadius) {
  if (inRoundRect(x, y, BODY)) {
    if (inKeyhole(x, y, keyholeRadius)) return [...KEYHOLE, 255];
    const t = (y - BODY.y0) / (BODY.y1 - BODY.y0);
    return [
      Math.round(BRASS_TOP[0] + (BRASS_BOTTOM[0] - BRASS_TOP[0]) * t),
      Math.round(BRASS_TOP[1] + (BRASS_BOTTOM[1] - BRASS_TOP[1]) * t),
      Math.round(BRASS_TOP[2] + (BRASS_BOTTOM[2] - BRASS_TOP[2]) * t),
      255,
    ];
  }
  if (inShackle(x, y)) return [...SHACKLE, 255];
  return [0, 0, 0, 0];
}

function renderIcon(size) {
  // The keyhole is a fixed fraction of the glyph, which disappears at 16px, so
  // the small size gets a proportionally larger one to stay legible.
  const keyholeRadius = size <= 16 ? 0.1 : 0.075;
  const rgba = Buffer.alloc(size * size * 4);
  const step = 1 / (size * SAMPLES);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (px * SAMPLES + sx + 0.5) * step;
          const y = (py * SAMPLES + sy + 0.5) * step;
          const [sr, sg, sb, sa] = sample(x, y, keyholeRadius);
          if (sa === 0) continue;
          r += sr;
          g += sg;
          b += sb;
          a += 1;
        }
      }
      const i = (py * size + px) * 4;
      if (a === 0) continue;
      rgba[i] = Math.round(r / a);
      rgba[i + 1] = Math.round(g / a);
      rgba[i + 2] = Math.round(b / a);
      rgba[i + 3] = Math.round((a / (SAMPLES * SAMPLES)) * 255);
    }
  }

  return encodePng(size, size, rgba);
}

await mkdir(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = renderIcon(size);
  const file = join(OUT_DIR, `icon${size}.png`);
  await writeFile(file, png);
  console.log(`wrote ${file} (${png.length} bytes)`);
}
