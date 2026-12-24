/**
 * EngineAdapter for nmrugg/stockfish.js v19.0.2 (Full & Lite, MT & ST).
 * Communicates strictly over Web Worker using UCI protocol.
 */

import { EngineAdapter } from './base-adapter.js';
import {
  parseUciOptionLine,
  parseUciInfoLine,
  parseBestMoveLine,
  buildPositionCommand,
} from './uci-parser.js';
import { isCrossOriginIsolated } from '../core/engine-catalog.js';

export class StockfishAdapter extends EngineAdapter {
  constructor(engineMeta) {
    super(engineMeta);
    this._worker = null;
    this._listeners = new Set();
    this._activeSearch = null;
    this._disposed = false;
    this._onCriticalError = null;
  }

  _emitLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return;

    if (line.startsWith('info string ') && line.toUpperCase().includes('CRITICAL ERROR')) {
      this._onCriticalError?.(line.slice('info string '.length));
    }

    for (const fn of Array.from(this._listeners)) {
      fn(line);
    }

    if (this._activeSearch) {
      if (line.startsWith('info ')) {
        const parsedInfo = parseUciInfoLine(line);
        if (parsedInfo && !parsedInfo.isString) {
          this._activeSearch.onInfo?.(parsedInfo);
        }
      } else if (line.startsWith('bestmove ')) {
        const bm = parseBestMoveLine(line);
        const active = this._activeSearch;
        this._activeSearch = null;
        active.resolve(bm);
      }
    }
  }

  _send(cmd) {
    if (!this._worker || this._disposed) return;
    this._worker.postMessage(cmd);
  }

  _waitFor(predicate, timeoutMs = 20000, label = 'UCI response') {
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

  async init(config = {}) {
    if (this.meta.requiresCOI && !isCrossOriginIsolated()) {
      throw new Error(`${this.meta.name} requires cross-origin isolation (SharedArrayBuffer). Start via start.bat / start.command or pick a Single-Threaded engine.`);
    }
    this._onCriticalError = config.onCriticalError || null;

    const workerUrl = new URL(this.meta.entryUrl, window.location.href).href;
    this._worker = new Worker(workerUrl);
    this._worker.onmessage = (event) => {
      const data = event.data;
      if (typeof data === 'string') {
        for (const l of data.split(/\r?\n/)) this._emitLine(l);
      } else if (data && typeof data.data === 'string') {
        this._emitLine(data.data);
      }
    };
    this._worker.onerror = (err) => {
      const message = err?.message || 'Stockfish worker failed to load.';
      this._onCriticalError?.(message);
      if (this._activeSearch) {
        const active = this._activeSearch;
        this._activeSearch = null;
        active.reject(new Error(message));
      }
    };

    const options = new Map();
    let engineName = this.meta.name;
    let engineAuthor = '';

    const captureListener = (line) => {
      if (line.startsWith('id name ')) {
        engineName = line.slice('id name '.length).trim();
      } else if (line.startsWith('id author ')) {
        engineAuthor = line.slice('id author '.length).trim();
      } else if (line.startsWith('option name ')) {
        const opt = parseUciOptionLine(line);
        if (opt) options.set(opt.name, opt);
      }
    };
    this._listeners.add(captureListener);

    try {
      // The Full build embeds a ~99 MB neural net in its .wasm file, so the
      // first compile can take well over half a minute on slower machines.
      const loadTimeoutMs = (this.meta.approxBytes || 0) > 50 * 1024 * 1024 ? 180000 : 60000;
      const uciReady = this._waitFor((l) => l === 'uciok', loadTimeoutMs, 'uciok');
      this._send('uci');
      await uciReady;
    } finally {
      this._listeners.delete(captureListener);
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
      runtimeMode: 'worker',
    };

    await this.waitReady();
    return this.capabilities;
  }

  async waitReady(timeoutMs = 60000) {
    const readyPromise = this._waitFor((l) => l === 'readyok', timeoutMs, 'readyok');
    this._send('isready');
    await readyPromise;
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

    // Always configure Threads BEFORE Hash
    if (supported.has('Threads')) {
      const targetThreads = this.capabilities.multiThreaded ? Math.max(1, Number(options.threads) || 1) : 1;
      setIfSupported('Threads', targetThreads);
    }

    if (supported.has('Hash') && options.hash) {
      setIfSupported('Hash', options.hash);
    }

    if (supported.has('UCI_Variant') && options.variant) {
      setIfSupported('UCI_Variant', options.variant);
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
    if (!this._worker || this._disposed) {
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
    const depth = Math.max(8, Math.min(26, Math.round(Number(limits.depth) || 18)));
    const goCmd = limits.moveTimeSec
      ? `go movetime ${Math.max(500, Math.round(limits.moveTimeSec * 1000))}`
      : `go depth ${depth}`;
    return this._runGo(positionState, goCmd, onInfo);
  }

  async stop() {
    if (!this._worker || this._disposed) return;
    if (!this._activeSearch) return;
    const active = this._activeSearch;
    this._activeSearch = null;
    try {
      const donePromise = this._waitFor((l) => l.startsWith('bestmove '), 4000, 'stop bestmove');
      this._send('stop');
      await donePromise;
    } catch {
      // Proceed even if engine took longer than stop grace period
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
      try { this._worker.postMessage('quit'); } catch {}
      try { this._worker.terminate(); } catch {}
      this._worker = null;
    }
  }
}
