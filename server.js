#!/usr/bin/env node
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { exec } = require('child_process');

const ROOT_DIR = path.resolve(__dirname);
const ENGINES_DIR = path.join(ROOT_DIR, 'engines');
const MANIFEST_PATH = path.join(ROOT_DIR, 'engines-manifest.json');
const DEFAULT_PORT = 8080;
const MAX_PORT_TRIES = 30;
const SAFE_NAME_RE = /^[A-Za-z0-9._-]+$/;
const CUSTOM_DIR_RE = /^custom-[A-Za-z0-9._-]+$/;
const ALLOWED_EXTENSIONS = new Set(['.js', '.wasm', '.nnue']);
const BLOCKED_ROOT_FILES = new Set(['server.py', 'server.js', 'server.ps1', 'start.bat', 'start.command']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.nnue': 'application/octet-stream',
};

const MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const ALLOWED_HOSTS = new Set((MANIFEST.allowedHosts || []).map((h) => h.toLowerCase()));
const CATALOG_MAP = new Map((MANIFEST.engines || []).map((e) => [e.id, e]));

let installInProgress = false;

function ensureEnginesDir() {
  fs.mkdirSync(ENGINES_DIR, { recursive: true });
}

function isWithin(target, base) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function setIsolationHeaders(res) {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  setIsolationHeaders(res);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', body.length);
  res.end(body);
}

function looksLikeHtml(buf) {
  const txt = buf.toString('utf8', 0, Math.min(buf.length, 512)).trimStart().toLowerCase();
  return (
    txt.startsWith('<!doctype') ||
    txt.startsWith('<html') ||
    txt.startsWith('<head') ||
    txt.startsWith('<body') ||
    (txt.startsWith('<?xml') && txt.includes('<html'))
  );
}

function validateFileHeader(kind, buf) {
  if (!buf || buf.length === 0) return 'File is empty.';
  if (looksLikeHtml(buf)) return 'File appears to be an HTML error page instead of an engine binary.';
  if (kind === 'wasm') {
    if (buf.length < 4 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
      return 'Invalid WebAssembly file (missing \\0asm magic header).';
    }
  }
  return null;
}

function scanNnueFiles(dir, dirName) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!SAFE_NAME_RE.test(name) || path.extname(name).toLowerCase() !== '.nnue') continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile()) {
        out.push({ name, size: st.size, url: `/engines/${dirName}/${name}` });
      }
    } catch {
      // ignore unreadable entry
    }
  }
  return out;
}

function listEnginesPayload() {
  ensureEnginesDir();
  const enginesOut = [];

  for (const item of MANIFEST.engines) {
    const engDir = path.join(ENGINES_DIR, item.directory);
    let allPresent = true;
    let totalSize = 0;
    const filesInfo = [];

    for (const fspec of item.files) {
      const fpath = path.join(engDir, fspec.name);
      let exists = false;
      let size = 0;
      if (isWithin(fpath, ENGINES_DIR) && fs.existsSync(fpath)) {
        const st = fs.statSync(fpath);
        if (st.isFile() && st.size > 0) {
          exists = true;
          size = st.size;
          totalSize += size;
        }
      }
      if (!exists) allPresent = false;
      filesInfo.push({
        name: fspec.name,
        kind: fspec.kind,
        approxBytes: fspec.approxBytes || 0,
        installed: exists,
        size,
        url: `/engines/${item.directory}/${fspec.name}`,
      });
    }

    enginesOut.push({
      ...item,
      entryUrl: `/engines/${item.directory}/${item.entryFile}`,
      baseUrl: `/engines/${item.directory}/`,
      installed: allPresent,
      totalSize,
      files: filesInfo,
      nnueFiles: item.supportsExternalNnue ? scanNnueFiles(engDir, item.directory) : [],
      custom: false,
    });
  }

  for (const name of fs.readdirSync(ENGINES_DIR).sort()) {
    if (!CUSTOM_DIR_RE.test(name)) continue;
    const engDir = path.join(ENGINES_DIR, name);
    if (!fs.statSync(engDir).isDirectory()) continue;

    let meta = {};
    const metaPath = path.join(engDir, 'meta.json');
    if (fs.existsSync(metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch {
        meta = {};
      }
    }

    const filesInDir = fs.readdirSync(engDir)
      .sort()
      .filter((f) => SAFE_NAME_RE.test(f) && ALLOWED_EXTENSIONS.has(path.extname(f).toLowerCase()))
      .map((f) => {
        const st = fs.statSync(path.join(engDir, f));
        return st.isFile() ? { name: f, size: st.size } : null;
      })
      .filter(Boolean);

    const jsFiles = filesInDir.filter((f) => f.name.endsWith('.js') && !f.name.endsWith('.worker.js'));
    const wasmFiles = filesInDir.filter((f) => f.name.endsWith('.wasm'));
    if (jsFiles.length === 0) continue;

    const entryFile = (meta.entryFile && jsFiles.some((f) => f.name === meta.entryFile))
      ? meta.entryFile
      : jsFiles[0].name;
    const totalSize = filesInDir.reduce((acc, f) => acc + f.size, 0);
    const adapterType = meta.adapterType === 'fairy' ? 'fairy' : 'stockfish';
    const multiThreaded = Boolean(meta.multiThreaded);

    enginesOut.push({
      id: name,
      name: meta.name || `Custom Engine (${name.slice(7)})`,
      family: adapterType === 'fairy' ? 'fairy-stockfish' : 'stockfish',
      version: 'local',
      adapterType,
      directory: name,
      entryFile,
      entryUrl: `/engines/${name}/${entryFile}`,
      baseUrl: `/engines/${name}/`,
      multiThreaded,
      requiresCOI: multiThreaded,
      approxBytes: totalSize,
      recommendedFor: 'Locally imported engine files.',
      memoryWarning: totalSize > 40 * 1024 * 1024,
      supportsVariants: adapterType === 'fairy',
      supportsExternalNnue: adapterType === 'fairy',
      installed: wasmFiles.length > 0 || entryFile.endsWith('-asm.js'),
      totalSize,
      files: filesInDir.map((f) => ({
        name: f.name,
        kind: path.extname(f.name).slice(1).toLowerCase(),
        approxBytes: f.size,
        installed: true,
        size: f.size,
        url: `/engines/${name}/${f.name}`,
      })),
      nnueFiles: scanNnueFiles(engDir, name),
      custom: true,
    });
  }

  return {
    server: 'node',
    enginesDir: ENGINES_DIR,
    engines: enginesOut,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          throw new Error('Expected JSON object.');
        }
        resolve(obj);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function validateUrlAllowed(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error(`Disallowed protocol: ${parsed.protocol}`);
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Disallowed host: ${parsed.hostname}`);
  }
  return parsed;
}

function downloadFileWithRedirects(rawUrl, destPart, kind, onProgress, abortSignal, redirectsLeft = 10) {
  return new Promise((resolve, reject) => {
    if (abortSignal.aborted) {
      reject(new Error('CANCELLED'));
      return;
    }

    let parsed;
    try {
      parsed = validateUrlAllowed(rawUrl);
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.get(
      parsed,
      {
        headers: {
          'User-Agent': 'ChessArenaLocalServer/1.0',
          Accept: '*/*',
        },
      },
      (upstream) => {
        const code = upstream.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && upstream.headers.location) {
          upstream.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects.'));
            return;
          }
          const nextUrl = new URL(upstream.headers.location, parsed).href;
          downloadFileWithRedirects(nextUrl, destPart, kind, onProgress, abortSignal, redirectsLeft - 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (code < 200 || code >= 300) {
          upstream.resume();
          reject(new Error(`HTTP ${code}`));
          return;
        }

        const expected = parseInt(upstream.headers['content-length'] || '0', 10) || 0;
        const out = fs.createWriteStream(destPart);
        let headBuf = Buffer.alloc(0);
        let loaded = 0;
        let validated = false;
        let failed = false;

        const failAndCleanup = (err) => {
          if (failed) return;
          failed = true;
          abortSignal.removeEventListener('abort', onAbort);
          upstream.destroy();
          out.destroy();
          try { if (fs.existsSync(destPart)) fs.unlinkSync(destPart); } catch {}
          reject(err);
        };

        const onAbort = () => failAndCleanup(new Error('CANCELLED'));
        abortSignal.addEventListener('abort', onAbort, { once: true });

        upstream.on('data', (chunk) => {
          if (failed) return;
          if (!validated) {
            headBuf = Buffer.concat([headBuf, chunk.subarray(0, Math.max(0, 512 - headBuf.length))]);
            if (headBuf.length >= 16) {
              const errMsg = validateFileHeader(kind, headBuf);
              if (errMsg) {
                failAndCleanup(new Error(errMsg));
                return;
              }
              validated = true;
            }
          }
          loaded += chunk.length;
          onProgress(loaded, expected);
        });

        upstream.on('error', failAndCleanup);
        out.on('error', failAndCleanup);

        upstream.pipe(out);
        out.on('finish', () => {
          if (failed) return;
          abortSignal.removeEventListener('abort', onAbort);
          if (loaded === 0) {
            failAndCleanup(new Error('Downloaded file is empty.'));
            return;
          }
          const errMsg = validateFileHeader(kind, headBuf);
          if (errMsg) {
            failAndCleanup(new Error(errMsg));
            return;
          }
          resolve({ loaded, expected });
        });
      }
    );

    const onAbortBeforeResp = () => {
      req.destroy();
      reject(new Error('CANCELLED'));
    };
    abortSignal.addEventListener('abort', onAbortBeforeResp, { once: true });
    req.on('response', () => abortSignal.removeEventListener('abort', onAbortBeforeResp));
    req.setTimeout(30000, () => {
      req.destroy(new Error('Download timed out.'));
    });
    req.on('error', (err) => {
      abortSignal.removeEventListener('abort', onAbortBeforeResp);
      reject(err);
    });
  });
}

async function handleInstallEngine(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const engineId = String(body.engineId || '').trim();
  const spec = CATALOG_MAP.get(engineId);
  if (!spec) {
    sendJson(res, 400, { error: 'Unknown or disallowed engineId.' });
    return;
  }

  const engDir = path.join(ENGINES_DIR, spec.directory);
  if (!isWithin(engDir, ENGINES_DIR)) {
    sendJson(res, 403, { error: 'Invalid engine directory.' });
    return;
  }

  if (installInProgress) {
    sendJson(res, 409, { error: 'Another engine installation is currently in progress.' });
    return;
  }

  installInProgress = true;
  setIsolationHeaders(res);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.flushHeaders();

  const abortCtrl = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortCtrl.abort();
    }
  });

  const emit = (evt) => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(`${JSON.stringify(evt)}\n`);
    }
  };

  const partFiles = [];
  try {
    ensureEnginesDir();
    fs.mkdirSync(engDir, { recursive: true });
    let totalExpectedAll = spec.files.reduce((sum, f) => sum + Math.max(1, f.approxBytes || 0), 0);
    let completedBytes = 0;

    emit({ type: 'start', engineId, totalBytes: totalExpectedAll, fileCount: spec.files.length });

    for (let i = 0; i < spec.files.length; i += 1) {
      const fspec = spec.files[i];
      if (!SAFE_NAME_RE.test(fspec.name)) {
        throw new Error(`Unsafe filename: ${fspec.name}`);
      }
      const dest = path.join(engDir, fspec.name);
      const part = path.join(engDir, `${fspec.name}.part`);
      if (!isWithin(dest, ENGINES_DIR) || !isWithin(part, ENGINES_DIR)) {
        throw new Error('Resolved path escaped engines directory.');
      }
      partFiles.push(part);

      let lastErr = null;
      let ok = false;

      for (const url of fspec.urls) {
        if (abortCtrl.signal.aborted) throw new Error('CANCELLED');
        emit({
          type: 'file_start',
          engineId,
          fileName: fspec.name,
          fileIndex: i + 1,
          fileCount: spec.files.length,
          url,
        });

        let lastEmit = 0;
        try {
          const result = await downloadFileWithRedirects(
            url,
            part,
            fspec.kind,
            (fileLoaded, fileExpected) => {
              const now = Date.now();
              if (now - lastEmit < 120) return;
              lastEmit = now;
              const overall = completedBytes + fileLoaded;
              const denom = Math.max(totalExpectedAll, overall, 1);
              emit({
                type: 'progress',
                engineId,
                fileName: fspec.name,
                fileLoaded,
                fileTotal: fileExpected || fspec.approxBytes || 0,
                loadedBytes: overall,
                totalBytes: denom,
                percent: Math.min(99.5, Number(((overall / denom) * 100).toFixed(1))),
              });
            },
            abortCtrl.signal
          );
          fs.renameSync(part, dest);
          completedBytes += result.loaded;
          ok = true;
          break;
        } catch (err) {
          if (err.message === 'CANCELLED') throw err;
          lastErr = err;
          try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch {}
          emit({
            type: 'warn',
            engineId,
            message: `Source failed for ${fspec.name}: ${err.message}. Trying fallback...`,
          });
        }
      }

      if (!ok) {
        throw new Error(`All sources failed for ${fspec.name}: ${lastErr ? lastErr.message : 'unknown'}`);
      }
    }

    emit({
      type: 'done',
      engineId,
      loadedBytes: completedBytes,
      totalBytes: completedBytes,
      percent: 100,
    });
  } catch (err) {
    if (err.message !== 'CANCELLED') {
      emit({ type: 'error', engineId, message: err.message });
    }
  } finally {
    for (const p of partFiles) {
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
    }
    installInProgress = false;
    if (!res.writableEnded) res.end();
  }
}

async function handleDeleteEngine(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const engineId = String(body.engineId || '').trim();
  const nnueName = body.nnueFileName ? String(body.nnueFileName).trim() : '';

  let dirName;
  if (CATALOG_MAP.has(engineId)) {
    dirName = CATALOG_MAP.get(engineId).directory;
  } else if (CUSTOM_DIR_RE.test(engineId)) {
    dirName = engineId;
  } else {
    sendJson(res, 400, { error: 'Invalid or disallowed engineId.' });
    return;
  }

  const engDir = path.join(ENGINES_DIR, dirName);
  if (!isWithin(engDir, ENGINES_DIR) || path.resolve(engDir) === path.resolve(ENGINES_DIR)) {
    sendJson(res, 403, { error: 'Unsafe delete target.' });
    return;
  }

  if (nnueName) {
    if (!SAFE_NAME_RE.test(nnueName) || !nnueName.toLowerCase().endsWith('.nnue')) {
      sendJson(res, 400, { error: 'Invalid NNUE filename.' });
      return;
    }
    const nnuePath = path.join(engDir, nnueName);
    if (!isWithin(nnuePath, ENGINES_DIR)) {
      sendJson(res, 403, { error: 'Unsafe delete path.' });
      return;
    }
    if (fs.existsSync(nnuePath)) fs.unlinkSync(nnuePath);
    sendJson(res, 200, { ok: true, deleted: nnueName });
    return;
  }

  if (fs.existsSync(engDir)) {
    fs.rmSync(engDir, { recursive: true, force: true });
  }
  sendJson(res, 200, { ok: true, deleted: engineId });
}

function handleUploadEngine(req, res, searchParams) {
  const targetId = (searchParams.get('engineId') || '').trim();
  const fileName = (searchParams.get('fileName') || '').trim();
  const displayName = (searchParams.get('displayName') || '').trim().slice(0, 80);
  const adapterTypeRaw = (searchParams.get('adapterType') || 'stockfish').trim();
  const adapterType = adapterTypeRaw === 'fairy' ? 'fairy' : 'stockfish';
  const multiThreaded = (searchParams.get('multiThreaded') || 'false').toLowerCase() === 'true';
  const isEntry = (searchParams.get('isEntry') || 'false').toLowerCase() === 'true';

  if (!SAFE_NAME_RE.test(fileName)) {
    sendJson(res, 400, { error: 'Invalid filename.' });
    return;
  }
  const ext = path.extname(fileName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    sendJson(res, 400, { error: `Unsupported extension: ${ext}` });
    return;
  }

  let dirName;
  let isCustom = false;
  if (CATALOG_MAP.has(targetId)) {
    dirName = CATALOG_MAP.get(targetId).directory;
  } else if (CUSTOM_DIR_RE.test(targetId)) {
    dirName = targetId;
    isCustom = true;
  } else {
    sendJson(res, 400, { error: 'Invalid upload engineId.' });
    return;
  }

  const contentLen = parseInt(req.headers['content-length'] || '0', 10);
  if (!contentLen || contentLen <= 0 || contentLen > 250 * 1024 * 1024) {
    sendJson(res, 400, { error: 'Invalid upload file size.' });
    return;
  }

  ensureEnginesDir();
  const engDir = path.join(ENGINES_DIR, dirName);
  const dest = path.join(engDir, fileName);
  const part = path.join(engDir, `${fileName}.part`);
  if (!isWithin(dest, ENGINES_DIR) || !isWithin(part, ENGINES_DIR)) {
    sendJson(res, 403, { error: 'Path traversal blocked.' });
    return;
  }

  fs.mkdirSync(engDir, { recursive: true });
  const out = fs.createWriteStream(part);
  let headBuf = Buffer.alloc(0);
  let bytes = 0;
  let finished = false;

  const fail = (msg) => {
    if (finished) return;
    finished = true;
    out.destroy();
    req.destroy();
    try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch {}
    sendJson(res, 400, { error: msg });
  };

  req.on('data', (chunk) => {
    if (headBuf.length < 512) {
      headBuf = Buffer.concat([headBuf, chunk.subarray(0, 512 - headBuf.length)]);
    }
    bytes += chunk.length;
    if (bytes > 250 * 1024 * 1024) {
      fail('Upload exceeded 250 MB limit.');
    }
  });
  req.on('error', (err) => fail(err.message));
  out.on('error', (err) => fail(err.message));

  req.pipe(out);
  out.on('finish', () => {
    if (finished) return;
    finished = true;
    const kind = ext === '.wasm' ? 'wasm' : ext.slice(1);
    const errMsg = validateFileHeader(kind, headBuf);
    if (errMsg || bytes === 0) {
      try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch {}
      sendJson(res, 400, { error: errMsg || 'Empty file.' });
      return;
    }

    fs.renameSync(part, dest);

    if (isCustom) {
      const metaPath = path.join(engDir, 'meta.json');
      let meta = {};
      if (fs.existsSync(metaPath)) {
        try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch {}
      }
      if (displayName) meta.name = displayName;
      meta.adapterType = adapterType;
      meta.multiThreaded = multiThreaded;
      if (isEntry && ext === '.js') meta.entryFile = fileName;
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
    }

    sendJson(res, 200, {
      ok: true,
      engineId: dirName,
      fileName,
      url: `/engines/${dirName}/${fileName}`,
      size: bytes,
    });
  });
}

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: 'Malformed URL.' });
    return;
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    sendJson(res, 400, { error: 'Invalid path.' });
    return;
  }

  const normalized = path.posix.normalize(decoded);
  if (normalized.startsWith('../') || normalized.includes('/../') || normalized === '/..') {
    sendJson(res, 403, { error: 'Forbidden path.' });
    return;
  }

  let rel = normalized.replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) rel = 'index.html';

  let target = path.join(ROOT_DIR, rel);
  if (!isWithin(target, ROOT_DIR)) {
    sendJson(res, 403, { error: 'Path traversal blocked.' });
    return;
  }

  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
    if (!isWithin(target, ROOT_DIR)) {
      sendJson(res, 403, { error: 'Forbidden directory.' });
      return;
    }
  }

  const baseName = path.basename(target);
  if (BLOCKED_ROOT_FILES.has(baseName) || baseName.startsWith('.')) {
    sendJson(res, 403, { error: 'Access denied.' });
    return;
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    sendJson(res, 404, { error: `File not found: ${rel}` });
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const st = fs.statSync(target);
  setIsolationHeaders(res);
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  res.setHeader('Content-Length', st.size);
  res.setHeader('Cache-Control', ext === '.wasm' || ext === '.nnue' ? 'public, max-age=86400' : 'no-cache');

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(target);
  stream.on('error', () => {
    if (!res.headersSent) sendJson(res, 500, { error: 'Read error.' });
    else res.destroy();
  });
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', 'http://localhost');
  if (req.method === 'GET' && reqUrl.pathname === '/api/engines') {
    sendJson(res, 200, listEnginesPayload());
  } else if (req.method === 'POST' && reqUrl.pathname === '/api/install-engine') {
    handleInstallEngine(req, res);
  } else if (req.method === 'POST' && reqUrl.pathname === '/api/delete-engine') {
    handleDeleteEngine(req, res);
  } else if (req.method === 'POST' && reqUrl.pathname === '/api/upload-engine') {
    handleUploadEngine(req, res, reqUrl.searchParams);
  } else if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, reqUrl.pathname);
  } else {
    sendJson(res, 405, { error: 'Method not allowed.' });
  }
});

function openBrowser(url) {
  const plat = process.platform;
  const cmd = plat === 'win32'
    ? `start "" "${url}"`
    : plat === 'darwin'
      ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

function listenOnFreePort(port) {
  if (port >= DEFAULT_PORT + MAX_PORT_TRIES) {
    console.error(`Could not find a free port starting at ${DEFAULT_PORT}.`);
    process.exit(1);
  }

  const onError = (err) => {
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      server.removeListener('error', onError);
      listenOnFreePort(port + 1);
    } else {
      console.error('Server error:', err);
      process.exit(1);
    }
  };

  server.once('error', onError);
  server.listen(port, '127.0.0.1', () => {
    server.removeListener('error', onError);
    ensureEnginesDir();
    const url = `http://localhost:${port}/`;
    console.log('============================================================');
    console.log(`Chess Arena is running at: ${url}`);
    console.log('Headers enabled: COOP=same-origin, COEP=require-corp, CORP=same-origin');
    console.log('Keep this window open while playing. Press Ctrl+C to stop.');
    console.log('============================================================');
    setTimeout(() => openBrowser(url), 400);
  });
}

listenOnFreePort(DEFAULT_PORT);
