/**
 * EngineAdapter for fairy-stockfish-nnue.wasm@1.1.12.
 * Uses fairy-worker.js Web Worker first; automatically falls back to main-thread
 * Emscripten Stockfish() pthread proxy if a browser forbids nested SharedArrayBuffer workers.
 */

import { EngineAdapter } from './base-adapter.js';
import {
  parseUciOptionLine,
  parseUciInfoLine,
  parseBestMoveLine,
  buildPositionCommand,
} from './uci-parser.js';
import { isCrossOriginIsolated } from '../core/engine-catalog.js';

function loadScriptOnce(url) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-fairy-src="${url}"]`);
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.dataset.fairySrc = url;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
    document.head.appendChild(script);
  });
}

export class FairyStockfishAdapter extends EngineAdapter {
  constructor(engineMeta) {
    super(engineMeta);
    this._worker = null;
    this._directInstance = null;
    this._listeners = new Set();
    this._activeSearch = null;
    this._disposed = false;
    this._onCriticalError = null;
    this._loadedNnueName = '';
  }

  _emitLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return;

    if (line.startsWith('info string ') && line.toUpperCase().includes('CRITICAL ERROR')) {
      this._onCriticalError?.(line.slice('info string '.length));
    }

    for (const fn of Array.from(this._listeners)) fn(line);

    if (this._activeSearch) {
      if (line.startsWith('info ')) {
        const info = parseUciInfoLine(line);
        if (info && !info.isString) this._activeSearch.onInfo?.(info);
      } else if (line.startsWith('bestmove ')) {
        const bm = parseBestMoveLine(line);
        const active = this._activeSearch;
        this._activeSearch = null;
        active.resolve(bm);
      }
    }
  }

  _send(cmd) {
    if (this._disposed) return;
    if (this._worker) {
      this._worker.postMessage({ type: 'cmd', cmd });
    } else if (this._directInstance) {
      this._directInstance.postMessage(cmd);
    }
  }

  _waitFor(predicate, timeoutMs = 25000, label = 'UCI response') {
    return new Promise((resolve, reject) => {
      let timer = null;
      const listener = (line) => {
        if (predicate(line)) {
          if (timer) clearTimeout(timer);
          this._listeners.delete(listener);
          resolve(line);
        }
      };
      this._listeners.add(listener);
      timer = setTimeout(() => {
        this._listeners.delete(listener);
        reject(new Error(`Timed out waiting for ${label}.`));
      }, timeoutMs);
    });
  }

  async _initViaWorker(baseUrl, entryUrl, nnueUrl, nnueFileName) {
    const workerScriptUrl = new URL('./src/engines/fairy-worker.js', window.location.href).href;
    const worker = new Worker(workerScriptUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error('Fairy-Stockfish worker initialization timed out.'));
      }, 25000);

      worker.onmessage = (event) => {
        const data = event.data;
        if (!data) return;
        if (data.type === 'ready') {
          clearTimeout(timer);
          resolve();
        } else if (data.type === 'nnue_loaded') {
          this._loadedNnueName = data.fileName || '';
        } else if (data.type === 'error') {
          clearTimeout(timer);
          worker.terminate();
          reject(new Error(data.message || 'Fairy-Stockfish worker init failed.'));
        } else if (data.type === 'line') {
          for (const l of String(data.line).split(/\r?\n/)) this._emitLine(l);
        }
      };
      worker.onerror = (err) => {
        clearTimeout(timer);
        worker.terminate();
        reject(new Error(err?.message || 'Nested worker error.'));
      };
      worker.postMessage({ type: 'init', baseUrl, entryUrl, nnueUrl, nnueFileName });
    });
    this._worker = worker;
    return 'worker';
  }

  async _initDirectProxy(baseUrl, entryUrl, nnueUrl, nnueFileName) {
    await loadScriptOnce(entryUrl);
    if (typeof window.Stockfish !== 'function') {
      throw new Error('Fairy-Stockfish factory function was not found.');
    }
    const inst = await window.Stockfish({
      locateFile: (file) => `${baseUrl}${file}`,
    });
    inst.addMessageListener((line) => {
      for (const l of String(line).split(/\r?\n/)) this._emitLine(l);
    });
    if (nnueUrl && nnueFileName && inst.FS) {
      const resp = await fetch(nnueUrl, { cache: 'force-cache' });
      if (!resp.ok) throw new Error(`Failed to fetch NNUE file (${resp.status}).`);
      const bytes = new Uint8Array(await resp.arrayBuffer());
      inst.FS.writeFile(`/${nnueFileName}`, bytes);
      this._loadedNnueName = nnueFileName;
    }
    this._directInstance = inst;
    return 'pthread-proxy';
  }

  async init(config = {}) {
    if (this.meta.requiresCOI && !isCrossOriginIsolated()) {
      throw new Error('Fairy-Stockfish NNUE WASM requires cross-origin isolation (SharedArrayBuffer). Launch using start.bat / start.command.');
    }
    this._onCriticalError = config.onCriticalError || null;

    const baseUrl = new URL(this.meta.baseUrl, window.location.href).href;
    const entryUrl = new URL(this.meta.entryUrl, window.location.href).href;
    let nnueUrl = '';
    let nnueFileName = '';
    if (config.nnueFileName && this.meta.nnueFiles?.length) {
      const found = this.meta.nnueFiles.find((n) => n.name === config.nnueFileName);
      if (found) {
        nnueUrl = new URL(found.url, window.location.href).href;
        nnueFileName = found.name;
      }
    }

    let runtimeMode = 'worker';
    try {
      runtimeMode = await this._initViaWorker(baseUrl, entryUrl, nnueUrl, nnueFileName);
    } catch {
      runtimeMode = await this._initDirectProxy(baseUrl, entryUrl, nnueUrl, nnueFileName);
    }

    const options = new Map();
    let engineName = this.meta.name;
    let engineAuthor = '';

    const capture = (line) => {
      if (line.startsWith('id name ')) engineName = line.slice('id name '.length).trim();
      else if (line.startsWith('id author ')) engineAuthor = line.slice('id author '.length).trim();
      else if (line.startsWith('option name ')) {
        const opt = parseUciOptionLine(line);
        if (opt) options.set(opt.name, opt);
      }
    };
    this._listeners.add(capture);
    try {
      const ready = this._waitFor((l) => l === 'uciok', 35000, 'uciok');
      this._send('uci');
      await ready;
    } finally {
      this._listeners.delete(capture);
    }

    const threadsOpt = options.get('Threads');
    const canMultiThread = Boolean(
      this.meta.multiThreaded &&
      isCrossOriginIsolated() &&
      threadsOpt &&
      (threadsOpt.max ?? 1) > 1
    );

    this.capabilities = {
      name: engineName,
      author: engineAuthor,
      options,
      multiThreaded: canMultiThread,
      requiresCOI: Boolean(this.meta.requiresCOI),
      runtimeMode,
      loadedNnueName: this._loadedNnueName,
    };

    if (this._loadedNnueName && options.has('EvalFile')) {
      this._send(`setoption name EvalFile value /${this._loadedNnueName}`);
      if (options.has('Use NNUE')) {
        this._send('setoption name Use NNUE value true');
      }
    }

    await this.waitReady();
    return this.capabilities;
  }

  async waitReady(timeoutMs = 20000) {
    const p = this._waitFor((l) => l === 'readyok', timeoutMs, 'readyok');
    this._send('isready');
    await p;
  }

  async configure(options = {}) {
    await this.stop();
    const supported = this.capabilities.options;

    const setIfSupported = (name, value) => {
      const opt = supported.get(name);
      if (!opt) return;
      if (opt.type === 'spin') {
        let num = Math.round(Number(value));
        if (!Number.isFinite(num)) return;
        if (Number.isFinite(opt.min)) num = Math.max(opt.min, num);
        if (Number.isFinite(opt.max)) num = Math.min(opt.max, num);
        this._send(`setoption name ${name} value ${num}`);
      } else if (opt.type === 'check') {
        this._send(`setoption name ${name} value ${value ? 'true' : 'false'}`);
      } else {
        if (opt.vars?.length > 0 && !opt.vars.includes(String(value))) return;
        this._send(`setoption name ${name} value ${value}`);
      }
    };

    // Always send Threads before Hash
    if (supported.has('Threads')) {
      const targetThreads = this.capabilities.multiThreaded ? Math.max(1, Number(options.threads) || 1) : 1;
      setIfSupported('Threads', targetThreads);
    }

    if (supported.has('Hash') && options.hash) {
      setIfSupported('Hash', options.hash);
    }

    // Fairy-Stockfish requires UCI_Variant=chess when playing Traditional Chess
    if (supported.has('UCI_Variant')) {
      setIfSupported('UCI_Variant', options.variant || 'chess');
    }

    if (supported.has('MultiPV') && options.multiPV) {
      setIfSupported('MultiPV', options.multiPV);
    }

    if (supported.has('UCI_LimitStrength')) {
      setIfSupported('UCI_LimitStrength', Boolean(options.limitStrength));
    }

    if (options.limitStrength && supported.has('UCI_Elo') && options.elo != null) {
      setIfSupported('UCI_Elo', options.elo);
    } else if (!options.limitStrength && supported.has('Skill Level') && options.skillLevel != null) {
      setIfSupported('Skill Level', options.skillLevel);
    }

    await this.waitReady();
  }

  _runGo(positionState, goCommand, onInfo) {
    if ((!this._worker && !this._directInstance) || this._disposed) {
      return Promise.resolve({ bestMove: null, ponder: null, cancelled: true });
    }
    const posCmd = buildPositionCommand(positionState);
    return new Promise((resolve, reject) => {
      this._activeSearch = { resolve, reject, onInfo };
      this._send(posCmd);
      this._send(goCommand);
    });
  }

  async requestMove(positionState, limits = {}, onInfo = null) {
    await this.stop();
    const goCmd = limits.mode === 'depth'
      ? `go depth ${Math.max(1, Math.min(40, Math.round(Number(limits.depth) || 10)))}`
      : `go movetime ${Math.max(100, Math.round((Number(limits.moveTimeSec) || 1.5) * 1000))}`;
    return this._runGo(positionState, goCmd, onInfo);
  }

  async analyze(positionState, limits = {}, onInfo = null) {
    await this.stop();
    const depth = Math.max(8, Math.min(24, Math.round(Number(limits.depth) || 16)));
    const goCmd = limits.moveTimeSec
      ? `go movetime ${Math.max(500, Math.round(limits.moveTimeSec * 1000))}`
      : `go depth ${depth}`;
    return this._runGo(positionState, goCmd, onInfo);
  }

  async stop() {
    if ((!this._worker && !this._directInstance) || this._disposed) return;
    if (!this._activeSearch) return;
    const active = this._activeSearch;
    this._activeSearch = null;
    try {
      const donePromise = this._waitFor((l) => l.startsWith('bestmove '), 4000, 'stop bestmove');
      this._send('stop');
      await donePromise;
    } catch {
      // continue cleanly
    } finally {
      active.resolve({ bestMove: null, ponder: null, cancelled: true });
    }
  }

  dispose() {
    this._disposed = true;
    if (this._activeSearch) {
      const active = this._activeSearch;
      this._activeSearch = null;
      active.resolve({ bestMove: null, ponder: null, cancelled: true });
    }
    this._listeners.clear();
    if (this._worker) {
      try { this._worker.postMessage({ type: 'dispose' }); } catch {}
      try { this._worker.terminate(); } catch {}
      this._worker = null;
    }
    if (this._directInstance) {
      try { this._directInstance.postMessage?.('quit'); } catch {}
      try { this._directInstance.terminate?.(); } catch {}
      this._directInstance = null;
    }
  }
}
