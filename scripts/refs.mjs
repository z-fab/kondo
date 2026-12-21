// Reading images under .kondo/refs/ for the board payload (kondo 2.1–2.3).
//
// One reader for the Library's component shots and the journeys' screenshots, so both follow the same
// containment rules: the file must resolve, after every symbolic link, to a regular file inside the
// repository's real .kondo/refs/ folder; its size and signature are checked on the open descriptor; at
// most maxBytes are read. Anything else returns null and the caller sends the plain path instead.
import fs from "node:fs";
import path from "node:path";

const SIGNATURES = [
  { mime: "image/png", test: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  { mime: "image/jpeg", test: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/webp", test: (b) => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
];

export const REF_IMAGE_MAX = 400 * 1024;

function realOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function inside(child, parent) {
  return child === parent || child.startsWith(parent + path.sep);
}

// The real .kondo/refs/ folder of the repository, or null when it is missing or resolves outside the
// repository's real .kondo/ folder (a symbolic link pointing elsewhere).
export function refsRoot(repo) {
  const kondo = realOrNull(path.join(repo, ".kondo"));
  const repoReal = realOrNull(repo);
  if (!kondo || !repoReal || !inside(kondo, repoReal)) return null;
  const refs = realOrNull(path.join(kondo, "refs"));
  if (!refs || !inside(refs, kondo) || refs === kondo) return null;
  return refs;
}

// rel: a path relative to .kondo/ ("refs/library/x@abc1234.png") or to the repository (".kondo/refs/…").
// Returns { dataUri, bytes, mime } or null.
export function readRefImage(repo, rel, { maxBytes = REF_IMAGE_MAX } = {}) {
  const root = refsRoot(repo);
  if (!root || typeof rel !== "string" || !rel || rel.includes("\0")) return null;
  const clean = rel.replace(/^\.kondo\//, "");
  if (!/^refs\//.test(clean)) return null;
  const real = realOrNull(path.join(repo, ".kondo", clean));
  if (!real || !inside(real, root) || real === root) return null;
  let fd;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size === 0 || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    if (off !== st.size) return null;
    const sig = SIGNATURES.find((s) => s.test(buf));
    if (!sig) return null;
    return { dataUri: `data:${sig.mime};base64,${buf.toString("base64")}`, bytes: st.size, mime: sig.mime };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

// A budget shared by everything inlined into one payload (the whole board, not per card).
export function imageBudget(totalBytes = 8 * 1024 * 1024) {
  let left = totalBytes;
  return {
    take(repo, rel, opts) {
      if (left <= 0) return null;
      const img = readRefImage(repo, rel, opts);
      if (!img || img.bytes > left) return null;
      left -= img.bytes;
      return img;
    },
    get left() {
      return left;
    },
  };
}
