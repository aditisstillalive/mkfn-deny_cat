// Deny Everything: The Cat on the Keyboard — make.fun picture entry.
// Draws one 1024x1024 PNG to /output/entry.png with no network and no dependencies:
// a tiny supersampled polygon rasterizer, a 5x7 phosphor font and a PNG encoder,
// all below. The scene: an orange tabby sitting ON the keyboard, paw still pressing
// keys, caught and wearing its most innocent face (halo included), while the monitor
// glows with gibberish that ends in the cat's own typed alibi: "THE DOG DID IT."

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const OUT = process.env.ENTRY_OUT ?? "/output/entry.png";
const W = 1024, H = 1024, S = 3; // S x S supersampling for anti-aliasing
const SW = W * S, SH = H * S;
const img = new Float32Array(SW * SH * 3);

type Pt = [number, number];
type Col = number[]; // [r,g,b] or [r,g,b,a], 0..255 / 0..1
type Paint = Col | ((x: number, y: number) => Col);

// ---------- colour + paint helpers ----------
function hex(h: string, a = 1): Col {
  const n = parseInt(h.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}
function mix(a: Col, b: Col, t: number): Col {
  return [0, 1, 2, 3].map((i) => (a[i] ?? 1) + ((b[i] ?? 1) - (a[i] ?? 1)) * t);
}
function ramp(stops: [number, Col][], t: number): Col {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
      return mix(c0, c1, (t - t0) / (t1 - t0));
    }
  }
  return stops[stops.length - 1][1];
}
const linear = (x0: number, y0: number, x1: number, y1: number, stops: [number, Col][]) => {
  const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy;
  return (x: number, y: number) => ramp(stops, ((x - x0) * dx + (y - y0) * dy) / L);
};
const radial = (cx: number, cy: number, r: number, stops: [number, Col][]) =>
  (x: number, y: number) => ramp(stops, Math.hypot(x - cx, y - cy) / r);

// ---------- geometry ----------
function ellipse(cx: number, cy: number, rx: number, ry: number, rot = 0, n = 72): Pt[] {
  const c = Math.cos(rot), s = Math.sin(rot), out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, x = Math.cos(a) * rx, y = Math.sin(a) * ry;
    out.push([cx + x * c - y * s, cy + x * s + y * c]);
  }
  return out;
}
const circle = (cx: number, cy: number, r: number, n = 48) => ellipse(cx, cy, r, r, 0, n);
function rrect(x: number, y: number, w: number, h: number, r: number): Pt[] {
  const out: Pt[] = [];
  const corner = (cx: number, cy: number, a0: number) => {
    for (let i = 0; i <= 6; i++) {
      const a = a0 + (i / 6) * (Math.PI / 2);
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  corner(x + w - r, y + r, -Math.PI / 2);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, Math.PI / 2);
  corner(x + r, y + r, Math.PI);
  return out;
}
function cubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, n = 24): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}
/** Chain of cubic segments: start point, then [c1, c2, end] triples. */
function path(start: Pt, ...segs: [Pt, Pt, Pt][]): Pt[] {
  let cur = start;
  const out: Pt[] = [start];
  for (const [a, b, c] of segs) {
    out.push(...cubic(cur, a, b, c).slice(1));
    cur = c;
  }
  return out;
}
function area(p: Pt[]) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}
const orient = (p: Pt[]) => (area(p) < 0 ? p.slice().reverse() : p);
/** A thick polyline as a union of quads and round joints (all wound the same way). */
function strokeShape(pts: Pt[], w: number, closed = false): Pt[][] {
  const r = w / 2, out: Pt[][] = [];
  const n = pts.length, segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (L < 1e-6) continue;
    const nx = (-dy / L) * r, ny = (dx / L) * r;
    out.push(orient([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]));
  }
  for (const p of pts) out.push(circle(p[0], p[1], r, Math.max(8, Math.min(32, Math.round(r * 2)))));
  return out;
}

/** A rounded limb along pts whose radius tapers from r0 to r1 (union of discs and quads). */
function limb(pts: Pt[], r0: number, r1: number): Pt[][] {
  const out: Pt[][] = [], n = pts.length;
  const rad = (i: number) => r0 + ((r1 - r0) * i) / (n - 1);
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i], b = pts[i + 1], ra = rad(i), rb = rad(i + 1);
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (L < 1e-6) continue;
    const nx = -dy / L, ny = dx / L;
    out.push(orient([[a[0] + nx * ra, a[1] + ny * ra], [b[0] + nx * rb, b[1] + ny * rb], [b[0] - nx * rb, b[1] - ny * rb], [a[0] - nx * ra, a[1] - ny * ra]]));
  }
  pts.forEach((p, i) => out.push(circle(p[0], p[1], rad(i), 40)));
  return out;
}
/** One side edge of a limb (side +1 / -1), from fraction t0 to the end, for inner contours. */
function limbEdge(pts: Pt[], r0: number, r1: number, side: number, t0: number): Pt[] {
  const n = pts.length, out: Pt[] = [];
  for (let i = Math.floor(t0 * (n - 1)); i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const r = r0 + ((r1 - r0) * i) / (n - 1);
    out.push([pts[i][0] - (dy / L) * r * side, pts[i][1] + (dx / L) * r * side]);
  }
  return out;
}

// ---------- rasterizer: nonzero (or even-odd) scanline fill at S x S samples ----------
function fill(polys: Pt[] | Pt[][], paint: Paint, alpha = 1, evenOdd = false) {
  const list: Pt[][] = typeof (polys as Pt[])[0][0] === "number" ? [polys as Pt[]] : (polys as Pt[][]);
  const E: number[] = [];
  let minY = Infinity, maxY = -Infinity;
  for (const poly of list) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const ax = a[0] * S, ay = a[1] * S, bx = b[0] * S, by = b[1] * S;
      if (ay === by) continue;
      if (ay < by) E.push(ax, ay, bx, by, 1);
      else E.push(bx, by, ax, ay, -1);
      minY = Math.min(minY, ay, by);
      maxY = Math.max(maxY, ay, by);
    }
  }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(SH - 1, Math.ceil(maxY));
  const fixed = Array.isArray(paint) ? paint : null;
  const xs: number[] = [], ds: number[] = [], ord: number[] = [];
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    xs.length = 0; ds.length = 0; ord.length = 0;
    for (let k = 0; k < E.length; k += 5) {
      if (yc >= E[k + 1] && yc < E[k + 3]) {
        xs.push(E[k] + ((yc - E[k + 1]) / (E[k + 3] - E[k + 1])) * (E[k + 2] - E[k]));
        ds.push(E[k + 4]);
        ord.push(ord.length);
      }
    }
    if (xs.length < 2) continue;
    ord.sort((i, j) => xs[i] - xs[j]);
    let w = 0;
    for (let k = 0; k < ord.length - 1; k++) {
      w += evenOdd ? 1 : ds[ord[k]];
      const inside = evenOdd ? (w & 1) === 1 : w !== 0;
      if (!inside) continue;
      const xa = Math.max(0, Math.ceil(xs[ord[k]] - 0.5));
      const xb = Math.min(SW - 1, Math.floor(xs[ord[k + 1]] - 0.5));
      let idx = (y * SW + xa) * 3;
      for (let x = xa; x <= xb; x++, idx += 3) {
        const c = fixed ?? (paint as (x: number, y: number) => Col)((x + 0.5) / S, yc / S);
        const a = alpha * (c[3] ?? 1);
        if (a <= 0) continue;
        img[idx] += (c[0] - img[idx]) * a;
        img[idx + 1] += (c[1] - img[idx + 1]) * a;
        img[idx + 2] += (c[2] - img[idx + 2]) * a;
      }
    }
  }
}
const stroke = (pts: Pt[], w: number, paint: Paint, alpha = 1, closed = false) =>
  fill(strokeShape(pts, w, closed), paint, alpha);

// ---------- 5x7 phosphor font ----------
const FONT: Record<string, string> = {
  A: "01110100011000111111100011000110001", B: "11110100011000111110100011000111110",
  C: "01110100011000010000100001000101110", D: "11110100011000110001100011000111110",
  E: "11111100001000011110100001000011111", F: "11111100001000011110100001000010000",
  G: "01110100011000010111100011000101111", H: "10001100011000111111100011000110001",
  I: "01110001000010000100001000010001110", J: "00111000100001000010000101001001100",
  K: "10001100101010011000101001001010001", L: "10000100001000010000100001000011111",
  M: "10001110111010110101100011000110001", N: "10001100011100110101100111000110001",
  O: "01110100011000110001100011000101110", P: "11110100011000111110100001000010000",
  Q: "01110100011000110001101011001001101", R: "11110100011000111110101001001010001",
  S: "01111100001000001110000010000111110", T: "11111001000010000100001000010000100",
  U: "10001100011000110001100011000101110", V: "10001100011000110001100010101000100",
  W: "10001100011000110101101011010101010", X: "10001100010101000100010101000110001",
  Y: "10001100010101000100001000010000100", Z: "11111000010001000100010001000011111",
  ";": "00000011000110000000011000010001000", "!": "00100001000010000100001000000000100",
  "?": "01110100010000100010001000000000100", ".": "00000000000000000000000000110001100",
  ",": "00000000000000000000011000010001000", "'": "00100001000100000000000000000000000",
  "/": "00001000100001000100010000100010000", "[": "01110010000100001000010000100001110",
  "]": "01110000100001000010000100001001110", "#": "01010010101111101010111110101001010",
  "=": "00000000001111100000111110000000000", "-": "00000000000000011111000000000000000",
  _: "00000000000000000000000000000011111", ">": "01000001000001000001000100010001000",
  "8": "01110100011000101110100011000101110", "0": "01110100011001110101110011000101110",
  " ": "00000000000000000000000000000000000", "█": "11111111111111111111111111111111111",
};
function text(str: string, x: number, y: number, px: number, color: Col, glow = 0, edge?: Col) {
  const dots: Pt[][] = [], rims: Pt[][] = [];
  let cx = x;
  for (const ch of str) {
    const g = FONT[ch] ?? FONT["?"];
    for (let r = 0; r < 7; r++)
      for (let c = 0; c < 5; c++)
        if (g[r * 5 + c] === "1") {
          dots.push(rrect(cx + c * px, y + r * px, px * 0.92, px * 0.92, px * 0.22));
          rims.push(rrect(cx + c * px - px * 0.3, y + r * px - px * 0.3, px * 1.52, px * 1.52, px * 0.4));
        }
    cx += px * 6;
  }
  if (edge) fill(rims, edge);
  if (glow > 0) {
    const halo: Pt[][] = [];
    cx = x;
    for (const ch of str) {
      const g = FONT[ch] ?? FONT["?"];
      for (let r = 0; r < 7; r++)
        for (let c = 0; c < 5; c++)
          if (g[r * 5 + c] === "1") halo.push(circle(cx + c * px + px * 0.46, y + r * px + px * 0.46, px * glow, 10));
      cx += px * 6;
    }
    fill(halo, color, 0.18);
  }
  fill(dots, color);
}
const textWidth = (str: string, px: number) => [...str].length * px * 6 - px;

// ---------- the scene ----------
const C = {
  wallTop: hex("#3a2238"), wallBot: hex("#8a4a34"),
  fur: hex("#f2a24e"), furDark: hex("#c9662a"), furLight: hex("#ffd9a0"),
  cream: hex("#fff4e2"), line: hex("#7a3a1a"), pink: hex("#ff9eb0"), ink: hex("#2a1712"),
  phosphor: hex("#8dffb8"), screenBg: hex("#0b1f1c"), gold: hex("#ffd34d"),
};

function background() {
  fill(rrect(-10, -10, W + 20, H + 20, 0), linear(0, 0, 0, 640, [[0, C.wallTop], [1, C.wallBot]]));
  // wallpaper stripes
  for (let x = 20; x < W; x += 64) fill(rrect(x, 0, 18, 640, 0), hex("#ffcf9a"), 0.05);
  // night window behind the cat's head
  fill(rrect(660, 20, 340, 270, 10), hex("#5a3422"));
  // a quiet, dark night sky so the halo and the "!" own this corner
  fill(rrect(676, 36, 308, 238, 4), linear(0, 36, 0, 274, [[0, hex("#0b1030")], [1, hex("#1c1f4a")]]));
  fill(circle(745, 92, 30), hex("#cfc49a"));
  fill(circle(732, 86, 27), hex("#0e1434")); // crescent bite
  for (const [sx, sy, r] of [[790, 120, 2], [850, 60, 2.2]] as const) fill(circle(sx, sy, r), hex("#b9b6a0"));
  fill(rrect(826, 36, 10, 238, 0), hex("#4a2a1c"));
  fill(rrect(676, 150, 308, 10, 0), hex("#4a2a1c"));
  // desk
  fill(rrect(-10, 560, W + 20, 480, 0), linear(0, 560, 0, 1024, [[0, hex("#7a4524")], [1, hex("#4a2612")]]));
  for (let i = 0; i < 9; i++)
    stroke(cubic([0, 600 + i * 48], [300, 590 + i * 50], [700, 615 + i * 46], [W, 600 + i * 49]), 3, hex("#3a1c0c"), 0.35);
  fill(rrect(-10, 556, W + 20, 10, 0), hex("#a8673a"));
}

function monitor() {
  // glow spilling on the wall
  fill(circle(320, 260, 430), radial(320, 260, 430, [[0, hex("#7affc0", 0.3)], [1, hex("#7affc0", 0)]]));
  fill(rrect(255, 470, 130, 100, 10), hex("#23232c"));
  fill(ellipse(320, 575, 140, 22), hex("#1b1b22"));
  fill(rrect(30, 34, 590, 452, 26), linear(0, 34, 0, 486, [[0, hex("#3d3d4a")], [1, hex("#22222b")]]));
  fill(rrect(58, 62, 534, 396, 10), linear(0, 62, 0, 458, [[0, hex("#0f2a26")], [1, C.screenBg]]));
  // title bar
  fill(rrect(58, 62, 534, 30, 0), hex("#1d4a40"));
  text("REPORT_FINAL.TXT", 72, 70, 2.2, hex("#bfffe0"));
  for (const [i, c] of ["#ff6b5b", "#ffc94d", "#62d977"].entries()) fill(circle(536 + i * 18, 77, 6), hex(c));
  // gibberish
  const lines = ["JJJJJJJJJJJJJJJJJ", "ASDF;;;;", "MMMMMMMMMMMMM,,", "PPPP[[[]]]]"];
  lines.forEach((ln, i) => text(ln, 78, 112 + i * 40, 4.6, C.phosphor, 1.1));
  // the alibi, typed big
  text("THE DOG", 84, 286, 8.6, hex("#ffe98a"), 1.1);
  text("DID IT.", 84, 366, 8.6, hex("#ffe98a"), 1.1);
  fill(rrect(84 + textWidth("DID IT.", 8.6) + 14, 366, 34, 60, 3), hex("#ffe98a"), 0.85);
  // scanlines + glass sheen
  for (let y = 94; y < 458; y += 4) fill(rrect(58, y, 534, 1.4, 0), hex("#000000"), 0.18);
  fill([[58, 62], [330, 62], [180, 458], [58, 458]], hex("#ffffff"), 0.04);
  // sticky note on the bezel
  fill([[40, 462], [150, 455], [156, 530], [46, 537]], hex("#ffe66b"));
  text("SAVE", 64, 476, 3.4, hex("#c0392b"));
  text("OFTEN", 56, 504, 2.9, hex("#c0392b"));
}

// keyboard as a perspective trapezoid; key(u,v) maps grid coords to the image
const KB = { tl: [70, 650] as Pt, tr: [930, 650] as Pt, br: [1010, 990] as Pt, bl: [10, 990] as Pt };
function kbPoint(u: number, v: number): Pt {
  const top: Pt = [KB.tl[0] + (KB.tr[0] - KB.tl[0]) * u, KB.tl[1]];
  const bot: Pt = [KB.bl[0] + (KB.br[0] - KB.bl[0]) * u, KB.bl[1]];
  const vv = Math.pow(v, 0.9);
  return [top[0] + (bot[0] - top[0]) * vv, top[1] + (bot[1] - top[1]) * vv];
}
const COLS = 14, ROWS = 5;
// the keys right under the guilty paw at (455, 858): columns 4-7, rows 2-3
const PRESSED = new Set(["4,2", "5,2", "6,2", "7,2", "4,3", "5,3", "6,3", "7,3"]);
function keyboard() {
  fill(ellipse(510, 1000, 520, 40), hex("#000000"), 0.35);
  fill([KB.tl, KB.tr, KB.br, KB.bl].map((p) => p) as Pt[], hex("#2b2d38"));
  fill([[KB.bl[0], KB.bl[1]], [KB.br[0], KB.br[1]], [KB.br[0], KB.br[1] + 22], [KB.bl[0], KB.bl[1] + 22]], hex("#191a22"));
  const pad = 0.012;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (r === 4 && c > 3 && c < 10 && c !== 4) continue; // spacebar row
      let u0 = c / COLS + pad, u1 = (c + 1) / COLS - pad;
      if (r === 4 && c === 4) u1 = 10 / COLS - pad;
      const v0 = r / ROWS + pad * 2, v1 = (r + 1) / ROWS - pad * 2;
      const pressed = PRESSED.has(`${c},${r}`);
      const q = [kbPoint(u0, v0), kbPoint(u1, v0), kbPoint(u1, v1), kbPoint(u0, v1)] as Pt[];
      const top = q.map(([x, y], i) => [x + (i % 3 === 0 ? 3 : -3), y - (pressed ? 0 : 9) + (i < 2 ? 3 : -3)] as Pt);
      if (pressed) {
        // sunk flush into the deck, in shadow
        fill(q, hex("#14151b"));
        fill(top, hex("#77715f"));
      } else {
        // solid skirt from the cap down to the deck, then the cap face
        fill([top[0], top[1], q[1], q[2], q[3], q[0]], hex("#a39d90"));
        fill([top[3], top[2], q[2], q[3]], hex("#8a8478"));
        fill(top, hex("#efebe2"));
      }
    }
  }
}

/** A white-socked paw seen from above: soft outline, three toe creases. */
function paw(cx: number, cy: number, rx: number, ry: number, rot: number) {
  fill(ellipse(cx, cy, rx + 6, ry + 6, rot), C.line);
  fill(ellipse(cx, cy, rx, ry, rot), linear(0, cy - ry, 0, cy + ry, [[0, hex("#ffffff")], [1, hex("#f1dcc4")]]));
  const c = Math.cos(rot), s = Math.sin(rot);
  for (const k of [-0.42, 0, 0.42]) {
    const lx = k * rx;
    const a: Pt = [cx + lx * c - -ry * 0.75 * s, cy + lx * s + -ry * 0.75 * c];
    const b: Pt = [cx + lx * c - -ry * 0.1 * s, cy + lx * s + -ry * 0.1 * c];
    stroke([a, b], 4.5, hex("#c9a07e"));
  }
}

/** The universal "caught!" mark. */
function bang(x: number, y: number, h: number, rot: number) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const T = (p: Pt[]) => p.map(([px, py]) => [x + px * c - py * s, y + px * s + py * c] as Pt);
  const bar = T([[-h * 0.16, 0], [h * 0.16, 0], [h * 0.08, h * 0.68], [-h * 0.08, h * 0.68]]);
  const dot = T(ellipse(0, h * 0.88, h * 0.11, h * 0.11, 0, 24));
  fill(strokeShape(bar, h * 0.12, true).concat(strokeShape(dot, h * 0.12, true)), C.ink);
  fill([bar, dot], hex("#ff4d3d"));
}

function cat() {
  // shadow on the keys
  fill(ellipse(700, 900, 250, 60), hex("#000000"), 0.3);
  // The guilty foreleg grows out of the LEFT shoulder; the other forearm is tucked under
  // the chest. Their outlines go down first, under the body fill, so no contour line
  // crosses a shoulder joint; only the parts outside the body keep a drawn edge.
  const leg = cubic([585, 615], [550, 700], [505, 780], [462, 838], 28);
  const arm = cubic([668, 770], [662, 800], [652, 830], [644, 862], 16);
  fill([ellipse(705, 800, 231, 146), ellipse(690, 650, 176, 206)], C.line);
  fill(limb(leg, 50, 42), C.line);
  // body + haunches
  fill([ellipse(705, 800, 225, 140), ellipse(690, 650, 170, 200)], C.fur);
  // tucked forearm goes in before the bib, so its top end disappears under the chest fur
  fill(limb(arm, 34, 36), C.fur);
  fill(ellipse(690, 640, 95, 140), linear(0, 520, 0, 780, [[0, C.cream], [1, C.furLight]]));
  for (const k of [0, 1, 2]) {
    stroke(cubic([520 + k * 14, 690 + k * 40], [560, 700 + k * 40], [570, 730 + k * 40], [560, 760 + k * 40]), 14, C.furDark, 0.8);
    stroke(cubic([890 - k * 14, 690 + k * 40], [850, 700 + k * 40], [840, 730 + k * 40], [850, 760 + k * 40]), 14, C.furDark, 0.8);
  }
  // green rim light from the monitor on the cat's screen side (replaces any warm glow);
  // painted before the foreleg so the leg stays solid orange in front of it
  const rim = linear(515, 0, 575, 0, [[0, hex("#7affc0", 0.3)], [1, hex("#7affc0", 0)]]);
  fill([ellipse(690, 650, 170, 200), ellipse(705, 800, 225, 140)], rim);
  // tail curls round the haunch and hides the hind foot, so only the two front paws show
  const tail = path([900, 820], [[990, 820], [1010, 950], [880, 962]], [[800, 970], [730, 955], [690, 950]]);
  stroke(tail, 74, C.line);
  stroke(tail, 64, C.fur);
  for (let i = 3; i < tail.length - 3; i += 8) stroke([tail[i], tail[i + 2]], 30, C.furDark, 0.7);
  // the guilty foreleg: rounded, furry, banded
  fill(limb(leg, 44, 36), C.fur);
  stroke(limbEdge(leg, 44, 36, -1, 0.4), 6, C.line);
  stroke(limbEdge(leg, 47, 39, 1, 0.18), 7, C.line);
  for (const t of [0.42, 0.6, 0.78]) {
    const i = Math.round(t * (leg.length - 1)), [x, y] = leg[i];
    stroke(cubic([x - 30, y - 24], [x - 10, y - 12], [x + 10, y - 2], [x + 30, y + 8]), 11, C.furDark, 0.8);
  }
  // the tucked forearm's contour, both sides, below the chest
  stroke(limbEdge(arm, 34, 36, 1, 0.35), 6, C.line);
  stroke(limbEdge(arm, 34, 36, -1, 0.35), 6, C.line);
  // impact marks around the paw
  for (const [a, l] of [[-2.7, 40], [-2.25, 48], [-1.8, 40], [2.9, 38], [2.45, 30]] as const) {
    const sx = 455 + Math.cos(a) * 92, sy = 858 + Math.sin(a) * 66;
    stroke([[sx, sy], [sx + Math.cos(a) * l, sy + Math.sin(a) * l]], 8, hex("#fff3c0"));
  }
  paw(455, 858, 70, 44, -0.15);
  // glowing letters fly up off the pressed keys in one arc, from just above the paw to the screen
  const arc = cubic([440, 800], [400, 700], [330, 610], [300, 490], 40);
  for (let i = 2; i < arc.length; i += 3) fill(circle(arc[i][0], arc[i][1], 3), C.phosphor, 0.55);
  const pops: [string, number, number][] = [[";", 0.12, 4.6], ["J", 0.38, 5.6], ["K", 0.63, 6.6], ["L", 0.88, 7.4]];
  for (const [ch, t, px] of pops) {
    const [x, y] = arc[Math.round(t * (arc.length - 1))];
    fill(circle(x, y, px * 7), radial(x, y, px * 7, [[0, hex("#8dffb8", 0.45)], [1, hex("#8dffb8", 0)]]));
    text(ch, x - px * 2.5, y - px * 3.5, px, C.phosphor, 1.4, hex("#0a3d26"));
  }
  // the other front paw, at the end of the tucked forearm
  paw(642, 882, 62, 36, 0.08);

  // ---- head ----
  const hx = 720, hy = 420;
  // ears flattened out sideways ("airplane ears": guilty), tips pointing out, not up
  const earL: Pt[] = [[572, 352], [486, 262], [656, 292]];
  const earR: Pt[] = earL.map(([x, y]) => [2 * hx - x, y] as Pt);
  const inner = (e: Pt[]) => {
    const cx = (e[0][0] + e[1][0] * 0.6 + e[2][0]) / 2.6, cy = (e[0][1] + e[1][1] * 0.6 + e[2][1]) / 2.6;
    return e.map(([x, y]) => [cx + (x - cx) * 0.58, cy + (y - cy) * 0.58 + 6] as Pt);
  };
  for (const e of [earL, earR]) stroke(e, 11, C.line, 1, true);
  fill([ellipse(hx, hy, 178, 151), ellipse(hx, hy + 42, 198, 118)], C.line);
  for (const e of [earL, earR]) {
    fill(e, C.fur);
    fill(inner(e), C.pink);
  }
  fill([ellipse(hx, hy, 172, 145), ellipse(hx, hy + 42, 192, 112)], C.fur);
  fill([ellipse(hx, hy, 172, 145), ellipse(hx, hy + 42, 192, 112)], linear(530, 0, 660, 0, [[0, hex("#7affc0", 0.3)], [1, hex("#7affc0", 0)]]));
  // forehead M stripes
  for (const dx of [-36, 0, 36]) stroke(cubic([hx + dx, 282], [hx + dx * 1.1, 300], [hx + dx * 0.9, 318], [hx + dx * 0.8, 334]), 14, C.furDark);
  stroke(cubic([544, 430], [570, 432], [590, 436], [604, 442]), 12, C.furDark);
  stroke(cubic([896, 430], [870, 432], [850, 436], [836, 442]), 12, C.furDark);
  // muzzle
  fill([ellipse(hx - 30, hy + 64, 50, 38), ellipse(hx + 30, hy + 64, 50, 38), ellipse(hx, hy + 98, 34, 22)], C.cream);
  // blush
  fill(ellipse(hx - 112, hy + 58, 34, 20), C.pink, 0.55);
  fill(ellipse(hx + 112, hy + 58, 34, 20), C.pink, 0.55);
  // big innocent eyes looking right at you
  for (const ex of [hx - 66, hx + 66]) {
    const ey = hy + 2;
    fill(ellipse(ex, ey, 50, 56), C.ink);
    fill(ellipse(ex, ey, 44, 50), radial(ex, ey + 10, 56, [[0, hex("#d9f56a")], [1, hex("#6fae2a")]]));
    fill(ellipse(ex, ey + 4, 34, 42), hex("#140c0a"));
    fill(circle(ex + 14, ey - 16, 13), hex("#ffffff"));
    fill(circle(ex - 12, ey + 22, 6), hex("#ffffff"));
  }
  // "who, me?" brows: the left one arched high in protest, the right one low and worried
  stroke(cubic([602, 330], [616, 300], [646, 288], [676, 300]), 9, C.ink);
  stroke(cubic([768, 330], [790, 324], [816, 332], [840, 350]), 9, C.ink);
  // nose + a small tense, wobbly mouth
  fill([[hx - 14, hy + 50], [hx + 14, hy + 50], [hx, hy + 64]], C.pink);
  stroke([[hx, hy + 64], [hx, hy + 76]], 4, C.ink);
  const wob: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    wob.push([hx - 22 + 44 * t, hy + 84 + Math.sin(t * Math.PI * 3) * 3.5 - Math.sin(t * Math.PI) * 2]);
  }
  stroke(wob, 5, C.ink);
  // whiskers
  for (const s of [-1, 1])
    for (const k of [0, 1, 2]) stroke(cubic([hx + s * 70, hy + 70 + k * 10], [hx + s * 130, hy + 60 + k * 14], [hx + s * 180, hy + 58 + k * 20], [hx + s * 230, hy + 56 + k * 28]), 3, C.cream, 0.9);
  // halo
  fill(ellipse(hx, 228, 120, 40), radial(hx, 228, 120, [[0, hex("#fff3a0", 0.5)], [1, hex("#fff3a0", 0)]]));
  stroke(ellipse(hx, 228, 92, 22, 0, 64), 12, C.gold, 1, true);
  // sweat drop at the temple, below the ear; the red "!" up in the dark window: caught!
  const drop = path([920, 362], [[938, 392], [946, 410], [934, 426]], [[921, 440], [898, 426], [906, 398]]);
  stroke(drop, 6, hex("#1d5f8a"), 1, true);
  fill(drop, hex("#8fd3ff"));
  bang(930, 52, 128, 0.18);
}

// ---------- output: downsample + PNG ----------
function crcTable() {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
}
const CRC = crcTable();
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let c = 0xffffffff;
  for (const b of td) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function encodePNG(): Buffer {
  const rowLen = W * 3, raw = Buffer.alloc((rowLen + 1) * H);
  const px = new Uint8Array(rowLen * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // vignette
      const d = Math.hypot(x - W / 2, y - H / 2) / (W * 0.72);
      const v = 1 - 0.28 * d * d;
      for (let ch = 0; ch < 3; ch++) {
        let s = 0;
        for (let j = 0; j < S; j++)
          for (let i = 0; i < S; i++) s += img[((y * S + j) * SW + x * S + i) * 3 + ch];
        px[y * rowLen + x * 3 + ch] = Math.max(0, Math.min(255, Math.round((s / (S * S)) * v)));
      }
    }
  // Paeth filter on every row
  for (let y = 0; y < H; y++) {
    raw[y * (rowLen + 1)] = 4;
    for (let i = 0; i < rowLen; i++) {
      const a = i >= 3 ? px[y * rowLen + i - 3] : 0, b = y > 0 ? px[(y - 1) * rowLen + i] : 0;
      const c = i >= 3 && y > 0 ? px[(y - 1) * rowLen + i - 3] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      raw[y * (rowLen + 1) + 1 + i] = (px[y * rowLen + i] - pred) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

background();
monitor();
keyboard();
cat();
const png = encodePNG();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png);
console.log(`wrote ${OUT} (${png.length} bytes, ${W}x${H})`);
