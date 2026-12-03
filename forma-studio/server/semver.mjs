export const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export const isVersion = v => typeof v === 'string' && v.length <= 64 && VERSION_RE.test(v);

function cmpIdent(a, b) {
  const na = /^\d+$/.test(a), nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (na) return -1;
  if (nb) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function cmpSemver(a, b) {
  const ma = VERSION_RE.exec(a), mb = VERSION_RE.exec(b);
  if (!ma || !mb) throw new Error(`invalid version: ${!ma ? a : b}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d) return Math.sign(d);
  }
  if (!ma[4] && !mb[4]) return 0;
  if (!ma[4]) return 1;
  if (!mb[4]) return -1;
  const pa = ma[4].split('.'), pb = mb[4].split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const d = cmpIdent(pa[i], pb[i]);
    if (d) return Math.sign(d);
  }
  return 0;
}
