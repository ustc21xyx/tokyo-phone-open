import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { v4 as uuidv4 } from 'uuid';
import { MEDIA_DIR } from './db.js';

const THUMB_DIR = path.join(MEDIA_DIR, '.thumbs');
fs.mkdirSync(THUMB_DIR, { recursive: true });

// Persistent Python+Pillow worker for WebP prewarming (eliminates per-image python3 cold-start overhead).
// Idles out automatically after 60s of inactivity and uses unref() so it never blocks Node exit.
const WEBP_WORKER_IDLE_MS = 60_000;
const WEBP_JOB_TIMEOUT_MS = 15_000;
const WEBP_WORKER_PY = [
  'import sys, json',
  'from PIL import Image',
  'for line in sys.stdin:',
  '    line = line.strip()',
  '    if not line:',
  '        continue',
  '    try:',
  '        job = json.loads(line)',
  '        im = Image.open(job["src"]).convert("RGB")',
  '        im.save(job["dst"], "WEBP", quality=88, method=4)',
  '        sys.stdout.write(json.dumps({"id": job["id"], "ok": True}) + "\\n")',
  '    except Exception as e:',
  '        sys.stdout.write(json.dumps({"id": job.get("id", 0), "ok": False, "error": str(e)}) + "\\n")',
  '    sys.stdout.flush()',
].join('\n');

let webpChild = null;
let webpBuf = '';
let webpIdleTimer = null;
let webpNextId = 1;
const webpPending = new Map();

function settleAllWebpPending() {
  for (const [, entry] of webpPending) {
    clearTimeout(entry.timer);
    entry.resolve(entry.outPath);
  }
  webpPending.clear();
}

export function shutdownWebpWorker() {
  if (webpIdleTimer) {
    clearTimeout(webpIdleTimer);
    webpIdleTimer = null;
  }
  const child = webpChild;
  webpChild = null;
  webpBuf = '';
  if (child && !child.killed) {
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
  }
  settleAllWebpPending();
}

function scheduleWebpIdleShutdown() {
  if (webpIdleTimer) clearTimeout(webpIdleTimer);
  if (webpPending.size > 0 || !webpChild) return;
  webpIdleTimer = setTimeout(() => {
    if (webpPending.size === 0) shutdownWebpWorker();
  }, WEBP_WORKER_IDLE_MS);
  webpIdleTimer.unref?.();
}

function ensureWebpWorker() {
  if (webpChild && !webpChild.killed && webpChild.exitCode === null) {
    return webpChild;
  }
  const child = spawn('python3', ['-u', '-c', WEBP_WORKER_PY], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.unref?.();
  webpChild = child;
  webpBuf = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    webpBuf += chunk;
    let nl;
    while ((nl = webpBuf.indexOf('\n')) >= 0) {
      const line = webpBuf.slice(0, nl).trim();
      webpBuf = webpBuf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        const entry = webpPending.get(msg.id);
        if (entry) {
          webpPending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.resolve(entry.outPath);
        }
      } catch {}
    }
    scheduleWebpIdleShutdown();
  });

  const onStop = () => {
    if (webpChild === child) {
      webpChild = null;
      webpBuf = '';
    }
    if (webpIdleTimer) {
      clearTimeout(webpIdleTimer);
      webpIdleTimer = null;
    }
    settleAllWebpPending();
  };
  child.once('error', onStop);
  child.once('exit', onStop);
  return child;
}

/**
 * Pre-warm crisp full-res WebP (~110KB vs 2MB PNG) right after NovelAI writes a PNG so 4G loads in 0.2s.
 */
export function prewarmFullWebp(pngPath, filename) {
  const outPath = path.join(THUMB_DIR, `${filename}_full.webp`);
  if (fs.existsSync(outPath)) return Promise.resolve(outPath);

  return new Promise(resolve => {
    let child;
    try {
      child = ensureWebpWorker();
    } catch {
      return resolve(outPath);
    }
    if (webpIdleTimer) {
      clearTimeout(webpIdleTimer);
      webpIdleTimer = null;
    }
    const id = webpNextId++;
    const timer = setTimeout(() => {
      webpPending.delete(id);
      scheduleWebpIdleShutdown();
      resolve(outPath);
    }, WEBP_JOB_TIMEOUT_MS);
    timer.unref?.();
    webpPending.set(id, { resolve, outPath, timer });
    try {
      child.stdin.write(JSON.stringify({ id, src: pngPath, dst: outPath }) + '\n');
    } catch {
      webpPending.delete(id);
      clearTimeout(timer);
      resolve(outPath);
    }
  });
}

/**
 * Extract the first PNG file from NovelAI's ZIP buffer using Node built-in zlib.
 */
export function extractPngFromZip(buf) {
  // Already a raw PNG?
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return buf;
  }
  // Walk ZIP local file headers (PK\x03\x04)
  let offset = 0;
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const flags = buf.readUInt16LE(offset + 6);
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const dataStart = offset + 30 + nameLen + extraLen;
    if ((flags & 0x08) !== 0 || compSize === 0) {
      // Fallback: find via EOCD / Central Directory
      break;
    }
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const fileData = method === 0 ? compData : method === 8 ? zlib.inflateRawSync(compData) : null;
    if (fileData && fileData.length > 8 && fileData[0] === 0x89 && fileData[1] === 0x50) {
      return fileData;
    }
    offset = dataStart + compSize;
  }

  // Fallback: locate Central Directory (PK\x01\x02) for data-descriptor ZIPs
  const eocdPos = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocdPos >= 0 && eocdPos + 22 <= buf.length) {
    const cdOffset = buf.readUInt32LE(eocdPos + 16);
    const cdCount = buf.readUInt16LE(eocdPos + 10);
    let pos = cdOffset;
    for (let i = 0; i < cdCount && pos + 46 <= buf.length; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) break;
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const localOffset = buf.readUInt32LE(pos + 42);
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const compData = buf.subarray(dataStart, dataStart + compSize);
      const fileData = method === 0 ? compData : method === 8 ? zlib.inflateRawSync(compData) : null;
      if (fileData && fileData.length > 8 && fileData[0] === 0x89 && fileData[1] === 0x50) {
        return fileData;
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }
  }

  // Last resort: raw PNG header scan
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngIdx = buf.indexOf(pngSig);
  if (pngIdx >= 0) return buf.subarray(pngIdx);
  throw new Error('Failed to extract PNG from NovelAI response');
}

/**
 * Save a generated PNG buffer to MEDIA_DIR and pre-warm its full-res WebP cache.
 */
export async function saveGeneratedPng(pngBuf) {
  const filename = `nai_${Date.now()}_${uuidv4().slice(0, 8)}.png`;
  const filePath = path.join(MEDIA_DIR, filename);
  fs.writeFileSync(filePath, pngBuf);
  await prewarmFullWebp(filePath, filename);
  return { filename, filePath, fileUrl: `/media/${filename}` };
}
