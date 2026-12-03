import { deflateSync } from 'node:zlib';

function parseGlb(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 12, json, bin = new Uint8Array(0);
  while (off < u8.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const chunk = u8.subarray(off + 8, off + 8 + len);
    if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(chunk)); else bin = chunk;
    off += 8 + len;
  }
  return { json, bin };
}

export function mergeGlb(items) {
  const M = { asset: { version: '2.0', generator: 'forma-studio' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }], images: [], textures: [], samplers: [] };
  const bins = []; let binLen = 0, tris = 0;
  const matKey = new Map();
  for (const { name, bytes } of items) {
    const { json: g, bin } = parseGlb(bytes);
    const pad = (4 - (binLen % 4)) % 4; if (pad) { bins.push(new Uint8Array(pad)); binLen += pad; }
    const base = binLen; bins.push(bin); binLen += bin.byteLength;
    const bv0 = M.bufferViews.length, acc0 = M.accessors.length, img0 = M.images.length, tex0 = M.textures.length, smp0 = M.samplers.length;
    for (const bv of g.bufferViews || []) M.bufferViews.push({ ...bv, buffer: 0, byteOffset: (bv.byteOffset || 0) + base });
    for (const a of g.accessors || []) M.accessors.push({ ...a, bufferView: a.bufferView + bv0 });
    for (const im of g.images || []) M.images.push({ ...im, bufferView: im.bufferView !== undefined ? im.bufferView + bv0 : undefined });
    for (const sm of g.samplers || []) M.samplers.push(sm);
    for (const tx of g.textures || []) M.textures.push({ ...tx, source: tx.source + img0, sampler: tx.sampler !== undefined ? tx.sampler + smp0 : undefined });
    const matMap = (g.materials || []).map(m => {
      const key = JSON.stringify(m).includes('"index"') ? null : JSON.stringify(m);
      if (key && matKey.has(key)) return matKey.get(key);
      M.materials.push(JSON.parse(JSON.stringify(m), (k, v) => (k === 'index' && typeof v === 'number') ? v + tex0 : v));
      const id = M.materials.length - 1; if (key) matKey.set(key, id); return id;
    });
    const meshMap = (g.meshes || []).map(me => {
      M.meshes.push({ ...me, name, primitives: me.primitives.map(pr => {
        const np = { ...pr, attributes: Object.fromEntries(Object.entries(pr.attributes).map(([k, v]) => [k, v + acc0])) };
        if (pr.indices !== undefined) { np.indices = pr.indices + acc0; tris += g.accessors[pr.indices].count / 3; }
        if (pr.material !== undefined) np.material = matMap[pr.material];
        return np;
      }) });
      return M.meshes.length - 1;
    });
    const n0 = M.nodes.length;
    for (const n of g.nodes || []) {
      const nn = { ...n, name };
      if (n.mesh !== undefined) nn.mesh = meshMap[n.mesh];
      if (n.children) nn.children = n.children.map(c => c + n0);
      M.nodes.push(nn);
    }
    for (const r of (g.scenes?.[g.scene || 0]?.nodes || [])) M.scenes[0].nodes.push(r + n0);
  }
  for (const k of ['images', 'textures', 'samplers']) if (!M[k].length) delete M[k];
  M.buffers[0].byteLength = binLen;
  const binAll = new Uint8Array(binLen + ((4 - binLen % 4) % 4)); { let o = 0; for (const b of bins) { binAll.set(b, o); o += b.byteLength; } }
  const js = new TextEncoder().encode(JSON.stringify(M));
  const jsP = new Uint8Array(js.length + ((4 - js.length % 4) % 4)).fill(0x20); jsP.set(js);
  const total = 12 + 8 + jsP.length + 8 + binAll.length;
  const out = new Uint8Array(total); const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsP.length, true); dv.setUint32(16, 0x4E4F534A, true); out.set(jsP, 20);
  const o2 = 20 + jsP.length; dv.setUint32(o2, binAll.length, true); dv.setUint32(o2 + 4, 0x004E4942, true); out.set(binAll, o2 + 8);
  return { bytes: out, tris: Math.round(tris), materials: M.materials.length };
}

export function mergeStl(list) {
  let count = 0; for (const b of list) count += new DataView(b.buffer, b.byteOffset).getUint32(80, true);
  const out = Buffer.alloc(84 + count * 50);
  out.write('forma-studio merged STL', 0); out.writeUInt32LE(count, 80);
  let o = 84; for (const b of list) { const n = new DataView(b.buffer, b.byteOffset).getUint32(80, true); out.set(b.subarray(84, 84 + n * 50), o); o += n * 50; }
  return out;
}

const GLOW_RE = /^(bulb|glow|warm|flame|light|lamp|emiss)/i;
export function renderGlb(glb, { width = 960, azimuth = -60, elevation = 28, zoom = 1, night = false } = {}) {
  const W = Math.round(width), H = Math.round(W * 0.75);
  const { json, bin } = parseGlb(glb);
  const acc = i => { const a = json.accessors[i], bv = json.bufferViews[a.bufferView]; const n = { VEC3: 3, VEC2: 2, SCALAR: 1, VEC4: 4 }[a.type];
    const o = bin.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0); const C = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
    return new C(bin.buffer.slice(o, o + a.count * n * C.BYTES_PER_ELEMENT)); };
  const tris = [];
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (const node of json.nodes || []) {
    if (node.mesh === undefined) continue;
    for (const pr of json.meshes[node.mesh].primitives) {
      const P = acc(pr.attributes.POSITION), I = pr.indices !== undefined ? acc(pr.indices) : null;
      const m = json.materials?.[pr.material] || {}; const pb = m.pbrMetallicRoughness || {};
      const c = (pb.baseColorFactor || [0.8, 0.8, 0.8]).slice(0, 3); const glow = GLOW_RE.test(m.name || '');
      const v = k => [P[k * 3], -P[k * 3 + 2], P[k * 3 + 1]];
      const n = I ? I.length : P.length / 3;
      for (let t = 0; t < n; t += 3) {
        const a = v(I ? I[t] : t), b = v(I ? I[t + 1] : t + 1), d = v(I ? I[t + 2] : t + 2);
        tris.push([a, b, d, c, glow, pb.metallicFactor ?? 0]);
        for (const p of [a, b, d]) for (let k = 0; k < 3; k++) { if (p[k] < mn[k]) mn[k] = p[k]; if (p[k] > mx[k]) mx[k] = p[k]; }
      }
    }
  }
  const img = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const t = y / H; const i = (y * W + x) * 3;
    const top = night ? [0.02, 0.03, 0.09] : [0.55, 0.65, 0.8], bot = night ? [0.08, 0.07, 0.16] : [0.88, 0.9, 0.95];
    for (let k = 0; k < 3; k++) img[i + k] = top[k] * (1 - t) + bot[k] * t; }
  if (tris.length) {
    const ctr = mn.map((v, k) => (v + mx[k]) / 2), R = Math.max(1e-6, Math.hypot(...mx.map((v, k) => v - mn[k])) / 2);
    const A = azimuth * Math.PI / 180, E = elevation * Math.PI / 180;
    const fwd = [-Math.cos(E) * Math.cos(A), -Math.cos(E) * Math.sin(A), -Math.sin(E)];
    const dist = R * 3.1 / zoom, eye = ctr.map((c, k) => c - fwd[k] * dist);
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = a => { const l = Math.hypot(...a) || 1; return a.map(x => x / l); };
    const right = norm(cross(fwd, Math.abs(fwd[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1])), up = cross(right, fwd);
    const f = H / 2 / Math.tan(20 * Math.PI / 180);
    const proj = p => { const d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]]; const z = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2];
      return [W / 2 + f * (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / z, H / 2 - f * (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / z, z]; };
    const L1 = norm([0.4, -0.6, 0.8]), L2 = norm([-0.6, 0.5, 0.4]);
    const zb = new Float32Array(W * H).fill(1e30), glowBuf = night ? new Float32Array(W * H * 3) : null;
    for (const [a, b, c, col, glow, metal] of tris) {
      const n = norm(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]));
      const d1 = n[0] * L1[0] + n[1] * L1[1] + n[2] * L1[2], d2 = n[0] * L2[0] + n[1] * L2[1] + n[2] * L2[2];
      const s = glow ? (night ? 1.6 : 1.1) : night ? 0.12 + 0.25 * Math.max(0, n[2]) + 0.1 * Math.abs(d1) : 0.35 + 0.75 * Math.max(0, d1) + 0.2 * Math.max(0, d2) + 0.1 * metal;
      const sh = col.map(x => x * s);
      const pa = proj(a), pb = proj(b), pc = proj(c);
      if (pa[2] <= 0 || pb[2] <= 0 || pc[2] <= 0) continue;
      const x0 = Math.max(0, Math.floor(Math.min(pa[0], pb[0], pc[0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(pa[0], pb[0], pc[0])));
      const y0 = Math.max(0, Math.floor(Math.min(pa[1], pb[1], pc[1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(pa[1], pb[1], pc[1])));
      const ar = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]); if (Math.abs(ar) < 1e-12) continue;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((pb[0] - px) * (pc[1] - py) - (pb[1] - py) * (pc[0] - px)) / ar;
        const w1 = ((pc[0] - px) * (pa[1] - py) - (pc[1] - py) * (pa[0] - px)) / ar;
        const w2 = 1 - w0 - w1; if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * pa[2] + w1 * pb[2] + w2 * pc[2], idx = y * W + x;
        if (z < zb[idx]) { zb[idx] = z; img.set(sh, idx * 3); if (glowBuf) for (let k = 0; k < 3; k++) glowBuf[idx * 3 + k] = glow ? col[k] : 0; }
      }
    }
    if (glowBuf) {
      const r = Math.max(2, Math.round(W / 120)), tmp = new Float32Array(glowBuf.length);
      const blur = (src, dst, horiz) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s0 = 0, s1 = 0, s2 = 0;
        for (let d = -r; d <= r; d++) { const xx = horiz ? x + d : x, yy = horiz ? y : y + d; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = (yy * W + xx) * 3; s0 += src[j]; s1 += src[j + 1]; s2 += src[j + 2]; }
        const o = (y * W + x) * 3, k = 2 * r + 1; dst[o] = s0 / k; dst[o + 1] = s1 / k; dst[o + 2] = s2 / k; } };
      blur(glowBuf, tmp, true); blur(tmp, glowBuf, false);
      for (let i = 0; i < img.length; i++) img[i] += glowBuf[i] * 2.2;
    }
  }
  return encodePng(W, H, img);
}

const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function encodePng(W, H, img) {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W * 3; x++) {
    const v = img[y * W * 3 + x];
    raw[y * (W * 3 + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(255 * Math.pow(v / (1 + v * 0.15), 1 / 1.6))));
  }
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
