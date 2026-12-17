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
function text(str: string, x: number, y: number, px: number, color: Col, glow = 0) {
  const dots: Pt[][] = [];
  let cx = x;
  for (const ch of str) {
    const g = FONT[ch] ?? FONT["?"];
    for (let r = 0; r < 7; r++)
      for (let c = 0; c < 5; c++)
        if (g[r * 5 + c] === "1") dots.push(rrect(cx + c * px, y + r * px, px * 0.92, px * 0.92, px * 0.22));
    cx += px * 6;
  }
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
  fill(rrect(676, 36, 308, 238, 4), linear(0, 36, 0, 274, [[0, hex("#14204a")], [1, hex("#3b3f86")]]));
  fill(circle(745, 92, 34), hex("#fff3c4"));
  fill(circle(730, 85, 30), hex("#1a2552")); // crescent bite
  for (const [sx, sy, r] of [[720, 70, 3], [790, 120, 2.4], [850, 60, 2.6], [960, 200, 2.2], [740, 200, 2]] as const)
    fill(circle(sx, sy, r), hex("#fff6d8"));
  fill(rrect(826, 36, 10, 238, 0), hex("#5a3422"));
  fill(rrect(676, 150, 308, 10, 0), hex("#5a3422"));
  // warm lamp glow over the right wall
  fill(circle(1000, 380, 420), radial(1000, 380, 420, [[0, hex("#ffc27a", 0.45)], [1, hex("#ffc27a", 0)]]));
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
  const lines = ["JJJJJJJJJJJJJJJJ", "ASDFGHJKL;;;;;;;", "MMMMMMMMMMMM,,,,", "PPPP[[[[]]]]]]]]"];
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
const PRESSED = new Set(["7,2", "8,2", "7,3", "6,2", "8,3"]);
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
      const lift = pressed ? 2 : 9;
      fill(q.map(([x, y]) => [x, y + 2] as Pt), hex("#9c968a"));
      fill(q.map(([x, y], i) => [x + (i % 3 === 0 ? 3 : -3), y - lift + (i < 2 ? 3 : -3)] as Pt), pressed ? hex("#cfc9bc") : hex("#efebe2"));
    }
  }
}

/** A white-socked paw seen from above: soft outline, three toe creases. */
function paw(cx: number, cy: number, rx: number, ry: number, rot: number) {
  fill(ellipse(cx, cy + 4, rx + 5, ry + 5, rot), hex("#b8794a"));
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
  // tail wrapping round the front of the keyboard
  const tail = path([890, 860], [[980, 830], [1000, 950], [880, 960]], [[800, 968], [720, 950], [640, 960]]);
  stroke(tail, 72, C.line);
  stroke(tail, 62, C.fur);
  for (let i = 3; i < tail.length - 3; i += 8) stroke([tail[i], tail[i + 2]], 30, C.furDark, 0.7);
  // body + haunches
  fill([ellipse(705, 800, 231, 146), ellipse(690, 650, 176, 206)], C.line);
  fill([ellipse(705, 800, 225, 140), ellipse(690, 650, 170, 200)], C.fur);
  fill(ellipse(690, 640, 95, 140), linear(0, 520, 0, 780, [[0, C.cream], [1, C.furLight]]));
  for (const k of [0, 1, 2]) {
    stroke(cubic([520 + k * 14, 690 + k * 40], [560, 700 + k * 40], [570, 730 + k * 40], [560, 760 + k * 40]), 14, C.furDark, 0.8);
    stroke(cubic([890 - k * 14, 690 + k * 40], [850, 700 + k * 40], [840, 730 + k * 40], [850, 760 + k * 40]), 14, C.furDark, 0.8);
  }
  // resting back foot
  paw(870, 902, 74, 40, 0.05);
  // the guilty front leg: a tapered limb from the shoulder down onto the keys
  const leg = path([600, 600], [[560, 680], [500, 760], [420, 820]], [[440, 860], [480, 880], [500, 872]], [[560, 820], [620, 760], [680, 700]]);
  stroke(leg, 11, C.line);
  fill(leg, C.fur);
  for (const t of [0.3, 0.5, 0.7]) {
    const x = 600 + (430 - 600) * t, y = 640 + (830 - 640) * t;
    stroke(cubic([x - 18, y - 30], [x - 4, y - 18], [x + 16, y - 6], [x + 34, y + 4]), 12, C.furDark, 0.8);
  }
  // impact marks around the paw
  for (const [a, l] of [[-2.7, 40], [-2.25, 48], [-1.8, 40], [2.9, 38], [2.45, 30]] as const) {
    const sx = 455 + Math.cos(a) * 92, sy = 858 + Math.sin(a) * 66;
    stroke([[sx, sy], [sx + Math.cos(a) * l, sy + Math.sin(a) * l]], 8, hex("#fff3c0"));
  }
  paw(455, 858, 70, 44, -0.15);
  // letters popping off the pressed keys, arcing up to the screen
  const pops: [string, number, number, number][] = [[";", 268, 770, 5], ["J", 300, 690, 6.5], ["K", 360, 618, 7], ["L", 250, 600, 5.5]];
  for (const [ch, x, y, px] of pops) {
    fill(rrect(x - px * 1.4, y - px * 1.4, px * 7.8, px * 9.8, px * 1.6), hex("#0b1f1c"), 0.85);
    text(ch, x, y, px, C.phosphor, 1.3);
  }
  // other front paw, also on the keys
  paw(640, 880, 66, 38, 0.08);

  // ---- head ----
  const hx = 720, hy = 420;
  // ears, flattened out sideways (guilty)
  stroke([[562, 380], [560, 240], [660, 300]], 11, C.line, 1, true);
  stroke([[878, 380], [880, 240], [780, 300]], 11, C.line, 1, true);
  fill([ellipse(hx, hy, 178, 151), ellipse(hx, hy + 42, 198, 118)], C.line);
  fill([[562, 380], [560, 240], [660, 300]], C.fur);
  fill([[878, 380], [880, 240], [780, 300]], C.fur);
  fill([[578, 360], [576, 272], [640, 310]], C.pink);
  fill([[862, 360], [864, 272], [800, 310]], C.pink);
  fill([ellipse(hx, hy, 172, 145), ellipse(hx, hy + 42, 192, 112)], C.fur);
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
  // worried eyebrows, inner ends raised
  stroke(cubic([600, 352], [620, 340], [646, 330], [672, 324]), 9, C.ink);
  stroke(cubic([840, 352], [820, 340], [794, 330], [768, 324]), 9, C.ink);
  // nose + tiny "w" smile
  fill([[hx - 14, hy + 50], [hx + 14, hy + 50], [hx, hy + 64]], C.pink);
  stroke(path([hx - 24, hy + 78], [[hx - 18, hy + 88], [hx - 4, hy + 88], [hx, hy + 72]], [[hx + 4, hy + 88], [hx + 18, hy + 88], [hx + 24, hy + 78]]), 5, C.ink);
  // whiskers
  for (const s of [-1, 1])
    for (const k of [0, 1, 2]) stroke(cubic([hx + s * 70, hy + 70 + k * 10], [hx + s * 130, hy + 60 + k * 14], [hx + s * 180, hy + 58 + k * 20], [hx + s * 230, hy + 56 + k * 28]), 3, C.cream, 0.9);
  // halo
  fill(ellipse(hx, 228, 120, 40), radial(hx, 228, 120, [[0, hex("#fff3a0", 0.5)], [1, hex("#fff3a0", 0)]]));
  stroke(ellipse(hx, 228, 92, 22, 0, 64), 12, C.gold, 1, true);
  // sweat drop + startle marks: caught!
  fill(path([900, 300], [[920, 330], [930, 350], [918, 366]], [[905, 380], [882, 366], [890, 340]]), hex("#8fd3ff"));
  for (const [x0, y0, x1, y1] of [[900, 250, 924, 214], [918, 290, 958, 276], [610, 236, 592, 200]] as const)
    stroke([[x0, y0], [x1, y1]], 9, hex("#fff3c0"));
  bang(948, 110, 120, 0.18);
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
