// Draws the Studio toolbar icons (64×64 RGBA PNG) with anti-aliased shapes.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const N = 64, SS = 4;
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = (b) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(px) { const raw = Buffer.alloc(N * (N * 4 + 1)); for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4); }
  const h = Buffer.alloc(13); h.writeUInt32BE(N, 0); h.writeUInt32BE(N, 4); h[8] = 8; h[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]); }
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
// shapes: inside(x, y) -> bool, in 64-unit space
const seg = (ax, ay, bx, by, r) => (x, y) => { const dx = bx - ax, dy = by - ay; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= r; };
const poly = (pts) => (x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
const outline = (pts, r) => { const s = pts.map((p, i) => seg(...p, ...pts[(i + 1) % pts.length], r)); return (x, y) => s.some((f) => f(x, y)); };
const arc = (cx, cy, R, w, a0, a1) => (x, y) => { const d = Math.abs(Math.hypot(x - cx, y - cy) - R); if (d > w) return false; let a = (Math.atan2(y - cy, x - cx) * 180) / Math.PI; a = (a + 360) % 360; return a0 <= a1 ? a >= a0 && a <= a1 : a >= a0 || a <= a1; };
function draw(layers) { // layers: [[shape, '#rrggbb', alpha]] painted in order
  const px = Buffer.alloc(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) { const fx = x + (sx + 0.5) / SS, fy = y + (sy + 0.5) / SS; let cr = 0, cg = 0, cb = 0, ca = 0;
      for (const [f, col, al = 1] of layers) if (f(fx, fy)) { const [R, G, B] = hex(col); cr = cr * (1 - al) + R * al; cg = cg * (1 - al) + G * al; cb = cb * (1 - al) + B * al; ca = ca * (1 - al) + al; }
      r += cr; g += cg; b += cb; a += ca; }
    const n = SS * SS, i = (y * N + x) * 4; if (a > 0) { px[i] = r / a; px[i + 1] = g / a; px[i + 2] = b / a; } px[i + 3] = (a / n) * 255; }
  return png(px); }
const ORANGE = '#f29a1f', BLUE = '#4a9eff', LIGHT = '#9b9b9b';
// cube (isometric) at the lower left
const c = { x: 24, y: 40, s: 15 }, k = 0.58;
const top = [[c.x, c.y - c.s], [c.x + c.s, c.y - c.s * k * 2 + c.s * 0.16 + 2], [c.x, c.y - c.s * 0.16 + 0], [c.x - c.s, c.y - c.s * k * 2 + c.s * 0.16 + 2]];
const T = [c.x, c.y - c.s - 1], Rt = [c.x + c.s, c.y - c.s * 0.5], Ct = [c.x, c.y], Lt = [c.x - c.s, c.y - c.s * 0.5];
const Rb = [Rt[0], Rt[1] + c.s * 1.05], Cb = [Ct[0], Ct[1] + c.s * 1.05], Lb = [Lt[0], Lt[1] + c.s * 1.05];
const cubeFaces = [[poly([T, Rt, Ct, Lt]), ORANGE, 1], [poly([Lt, Ct, Cb, Lb]), '#c47a12', 1], [poly([Ct, Rt, Rb, Cb]), '#8f5a10', 1]];
const cubeEdges = [outline([T, Rt, Rb, Cb, Lb, Lt], 1.3), seg(...Lt, ...Ct, 1.3), seg(...Ct, ...Rt, 1.3), seg(...Ct, ...Cb, 1.3)];
const edgeCol = '#5a3606';
const live = draw([...cubeFaces, ...cubeEdges.map((f) => [f, edgeCol, 1]),
  [arc(40, 24, 9, 2.6, 270, 360), BLUE], [arc(40, 24, 17, 2.6, 270, 360), BLUE], [(x, y) => Math.hypot(x - 41, y - 23) <= 3.6, BLUE]]);
// flip faces: a triangle face, front half orange / back half blue, with a turning arrow
const tri = [[14, 50], [50, 50], [32, 18]];
const flip = draw([[poly(tri), ORANGE], [poly([[32, 18], [50, 50], [32, 50]]), BLUE], [outline(tri, 1.4), '#2b2b2b'], [seg(32, 19, 32, 49, 1.2), '#2b2b2b'],
  [arc(32, 36, 26, 2.6, 200, 330), LIGHT], [poly([[51, 13], [61, 18], [52, 25]]), LIGHT]]);
// keep: the cube with a green tick badge
const keepIcon = draw([...cubeFaces, ...cubeEdges.map((f) => [f, edgeCol, 1]), [(x, y) => Math.hypot(x - 45, y - 45) <= 15, '#1e1e1e'], [(x, y) => Math.hypot(x - 45, y - 45) <= 13, '#57ab5a'],
  [seg(38, 45.5, 43, 50.5, 2.4), '#ffffff'], [seg(43, 50.5, 52.5, 39.5, 2.4), '#ffffff']]);
const out = process.argv[2]; fs.writeFileSync(path.join(out, 'LiveLink.png'), live); fs.writeFileSync(path.join(out, 'FlipFaces.png'), flip); fs.writeFileSync(path.join(out, 'Keep.png'), keepIcon); console.log('written');
