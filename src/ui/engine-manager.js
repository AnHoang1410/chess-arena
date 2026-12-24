/**
 * Engine Manager UI inside Settings.
 * Handles 1-click download with NDJSON progress streaming, Cancel/Retry/Delete,
 * COI & CPU thread diagnostics, mobile RAM warning, and Local Engine/NNUE file import.
 */

import {
  fetchEnginesStatus,
  formatBytes,
  isCrossOriginIsolated,
  getDetectedThreads,
} from '../core/engine-catalog.js';
import { showToast, showModal } from './modals.js';

export class EngineManagerPanel {
  constructor({ isMobileLayout, onEnginesChanged }) {
    this.isMobileLayout = isMobileLayout;
    this.onEnginesChanged = onEnginesChanged;
    this.engines = [];
    this.activeAbort = null;
    this.activeInstallId = null;
    this.progressState = new Map(); // id -> { percent, loaded, total, text, error }
    this.el = document.createElement('div');
  }

  async refresh() {
    try {
      const data = await fetchEnginesStatus();
      this.engines = data.engines || [];
      this.serverType = data.server || 'unknown';
      this.render();
      this.onEnginesChanged?.(this.engines);
    } catch (err) {
      this.el.innerHTML = `<div class="alert-box alert-danger"><strong>Local Server API Unavailable:</strong> ${err.message} Start the app using <code>start.bat</code> or <code>start.command</code>.</div>`;
    }
  }

  async startInstall(engineId) {
    if (this.activeAbort) {
      showToast('Another download is already running.', 'warn');
      return;
    }
    const ctrl = new AbortController();
    this.activeAbort = ctrl;
    this.activeInstallId = engineId;
    this.progressState.set(engineId, { percent: 0, loaded: 0, total: 0, text: 'Connecting...', error: null });
    this.render();

    try {
      const resp = await fetch('/api/install-engine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engineId }),
        signal: ctrl.signal,
      });

      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        throw new Error(errData.error || `HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const raw of lines) {
          if (!raw.trim()) continue;
          const evt = JSON.parse(raw);
          if (evt.type === 'file_start') {
            this.progressState.set(engineId, {
              ...(this.progressState.get(engineId) || {}),
              text: `Downloading ${evt.fileName} (${evt.fileIndex}/${evt.fileCount})...`,
              error: null,
            });
            this._updateCardProgress(engineId);
          } else if (evt.type === 'progress') {
            this.progressState.set(engineId, {
              percent: evt.percent || 0,
              loaded: evt.loadedBytes || 0,
              total: evt.totalBytes || 0,
              text: `${evt.fileName}: ${evt.percent}% (${formatBytes(evt.loadedBytes)} / ${formatBytes(evt.totalBytes)})`,
              error: null,
            });
            this._updateCardProgress(engineId);
          } else if (evt.type === 'warn') {
            showToast(evt.message, 'warn', 4500);
          } else if (evt.type === 'error') {
            throw new Error(evt.message || 'Download failed.');
          } else if (evt.type === 'done') {
            this.progressState.delete(engineId);
            showToast('Engine installed successfully and ready for offline play!', 'success');
          }
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        this.progressState.delete(engineId);
        showToast('Installation cancelled.', 'info');
      } else {
        this.progressState.set(engineId, {
          percent: 0,
          loaded: 0,
          total: 0,
          text: '',
          error: err.message,
        });
        showToast(`Install failed: ${err.message}`, 'error', 5000);
      }
    } finally {
      this.activeAbort = null;
      this.activeInstallId = null;
      await this.refresh();
    }
  }

  cancelInstall() {
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
  }

  async deleteEngine(engineId, engineName) {
    const confirmed = await showModal({
      title: 'Delete Engine?',
      bodyHtml: `<p class="hint-text" style="font-size:0.9rem;">Remove <strong>${engineName}</strong> files from <code>./engines/</code> to free disk space?</p>`,
      actions: [
        { label: 'Cancel', value: false },
        { label: 'Delete', value: true, className: 'btn-danger' },
      ],
    });
    if (!confirmed) return;

    try {
      const resp = await fetch('/api/delete-engine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engineId }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Delete failed.');
      showToast(`${engineName} removed.`, 'info');
      await this.refresh();
    } catch (err) {
      showToast(`Failed to delete: ${err.message}`, 'error');
    }
  }

  async deleteNnue(engineId, fileName) {
    try {
      const resp = await fetch('/api/delete-engine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engineId, nnueFileName: fileName }),
      });
      if (!resp.ok) throw new Error('Delete failed.');
      showToast(`Removed ${fileName}.`, 'info');
      await this.refresh();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async uploadFile(file, params) {
    const query = new URLSearchParams(params).toString();
    const resp = await fetch(`/api/upload-engine?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const data = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
    if (!resp.ok) throw new Error(data.error || `Failed to upload ${file.name}`);
    return data;
  }

  async handleImportLocalEngine(fileList, adapterType, multiThreaded, customName) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    const jsFiles = files.filter((f) => f.name.endsWith('.js') && !f.name.endsWith('.worker.js'));
    if (jsFiles.length === 0) {
      showToast('Please select at least one .js engine file along with its .wasm file.', 'warn');
      return;
    }

    const safeSlug = `custom-${Date.now().toString(36)}`;
    const displayName = (customName || '').trim() || `Imported ${jsFiles[0].name.replace(/\.js$/i, '')}`;
    const entryName = jsFiles[0].name;

    try {
      for (const file of files) {
        await this.uploadFile(file, {
          engineId: safeSlug,
          fileName: file.name,
          displayName,
          adapterType,
          multiThreaded: multiThreaded ? 'true' : 'false',
          isEntry: file.name === entryName ? 'true' : 'false',
        });
      }
      showToast(`Imported "${displayName}" into ./engines/${safeSlug}/.`, 'success');
      await this.refresh();
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 'error', 5000);
    }
  }

  async handleImportNnue(engineId, file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.nnue')) {
      showToast('Please select a valid .nnue file.', 'warn');
      return;
    }
    try {
      await this.uploadFile(file, { engineId, fileName: file.name });
      showToast(`Imported NNUE network: ${file.name}`, 'success');
      await this.refresh();
    } catch (err) {
      showToast(`NNUE import failed: ${err.message}`, 'error');
    }
  }

  _updateCardProgress(engineId) {
    const state = this.progressState.get(engineId);
    const fill = this.el.querySelector(`[data-progress-fill="${engineId}"]`);
    const meta = this.el.querySelector(`[data-progress-meta="${engineId}"]`);
    if (fill && state) fill.style.width = `${state.percent || 0}%`;
    if (meta && state) meta.textContent = state.text || '';
  }

  render() {
    const coi = isCrossOriginIsolated();
    const threads = getDetectedThreads();
    const isMobile = this.isMobileLayout();
    const deviceMem = navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'Unknown';

    this.el.innerHTML = '';

    const section = document.createElement('div');
    section.className = 'settings-section';
    section.innerHTML = `
      <h3>Engine Manager</h3>
      <p class="hint-text">Download official Stockfish 19 or Fairy-Stockfish WebAssembly packages directly into <code>./engines/</code> via your local server. Once installed, Chess Arena runs 100% offline.</p>
      <div class="diag-strip">
        <div class="diag-chip">
          <span>crossOriginIsolated:</span>
          <span class="badge ${coi ? 'badge-ready' : 'badge-danger'}">${coi ? 'true (SharedArrayBuffer OK)' : 'false (Single-Thread Only)'}</span>
        </div>
        <div class="diag-chip">
          <span>CPU Threads Detected:</span>
          <strong>${threads}</strong>
        </div>
        <div class="diag-chip">
          <span>Approx. Device RAM:</span>
          <strong>${deviceMem}</strong>
        </div>
        <div class="diag-chip">
          <span>Server:</span>
          <strong>${this.serverType || 'local'}</strong>
        </div>
      </div>
      ${!coi ? `<div class="alert-box alert-danger"><strong>Cross-Origin Isolation is disabled.</strong> Multi-threaded engines and Fairy-Stockfish WASM require launching through <code>start.bat</code> / <code>start.command</code> so COOP/COEP headers are sent. You can still use Single-Threaded engines.</div>` : ''}
      ${isMobile ? `<div class="alert-box alert-warn"><strong>Mobile Memory Advisory:</strong> Stockfish 19 Full builds are ~94.5 MB each and require substantial RAM inside the browser tab. For smoother performance and stability on phones, prefer <strong>Stockfish 19 Lite (~1.7 MB)</strong>.</div>` : ''}
    `;

    const listEl = document.createElement('div');
    listEl.className = 'engine-list';

    for (const eng of this.engines) {
      const card = document.createElement('div');
      card.className = 'engine-card';
      const prog = this.progressState.get(eng.id);
      const isInstalling = this.activeInstallId === eng.id;
      const statusBadge = eng.installed
        ? `<span class="badge badge-ready">Installed</span>`
        : isInstalling
          ? `<span class="badge badge-info">Installing...</span>`
          : prog?.error
            ? `<span class="badge badge-danger">Error</span>`
            : `<span class="badge badge-dev">Not Installed</span>`;

      const sizeText = eng.installed
        ? formatBytes(eng.totalSize)
        : `~${formatBytes(eng.approxBytes)}`;

      const top = document.createElement('div');
      top.className = 'engine-card-top';
      top.innerHTML = `
        <div style="flex:1;min-width:200px;">
          <div class="engine-card-title">${eng.name} ${statusBadge}</div>
          <div class="engine-card-sub">
            v${eng.version} | ${sizeText} | ${eng.multiThreaded ? 'Multi-Threaded' : 'Single-Threaded'}
            ${eng.requiresCOI && !coi ? ' | <strong style="color:var(--danger);">Needs COI</strong>' : ''}
          </div>
          <div class="hint-text">${eng.recommendedFor}</div>
          ${eng.memoryWarning && isMobile ? `<div class="hint-text" style="color:var(--warn);">High RAM usage warning (~94.5 MB) on Mobile devices.</div>` : ''}
        </div>
      `;

      const actions = document.createElement('div');
      actions.className = 'engine-card-actions';

      if (isInstalling) {
        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'btn btn-sm btn-danger';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => this.cancelInstall());
        actions.appendChild(cancelBtn);
      } else {
        if (!eng.custom && !eng.installed) {
          const installBtn = document.createElement('button');
          installBtn.className = 'btn btn-sm btn-primary';
          installBtn.textContent = prog?.error ? 'Retry' : 'Install';
          installBtn.disabled = Boolean(this.activeInstallId);
          installBtn.addEventListener('click', () => this.startInstall(eng.id));
          actions.appendChild(installBtn);
        }
        if (eng.installed) {
          if (eng.supportsExternalNnue) {
            const nnueInput = document.createElement('input');
            nnueInput.type = 'file';
            nnueInput.accept = '.nnue';
            nnueInput.className = 'hidden';
            nnueInput.addEventListener('change', (e) => {
              this.handleImportNnue(eng.id, e.target.files?.[0]);
              nnueInput.value = '';
            });
            const nnueBtn = document.createElement('button');
            nnueBtn.className = 'btn btn-sm';
            nnueBtn.textContent = 'Import .nnue File';
            nnueBtn.addEventListener('click', () => nnueInput.click());
            actions.appendChild(nnueInput);
            actions.appendChild(nnueBtn);
          }

          const delBtn = document.createElement('button');
          delBtn.className = 'btn btn-sm btn-danger';
          delBtn.textContent = 'Delete';
          delBtn.addEventListener('click', () => this.deleteEngine(eng.id, eng.name));
          actions.appendChild(delBtn);
        }
      }

      top.appendChild(actions);
      card.appendChild(top);

      if (isInstalling || prog?.error) {
        const progWrap = document.createElement('div');
        progWrap.className = 'progress-wrap';
        progWrap.innerHTML = prog?.error
          ? `<div class="alert-box alert-danger" style="margin:2px 0;">${prog.error}</div>`
          : `
            <div class="progress-track">
              <div class="progress-fill" data-progress-fill="${eng.id}" style="width:${prog?.percent || 0}%"></div>
            </div>
            <div class="progress-meta">
              <span data-progress-meta="${eng.id}">${prog?.text || 'Starting...'}</span>
            </div>
          `;
        card.appendChild(progWrap);
      }

      if (eng.supportsExternalNnue && eng.installed) {
        const nnueBox = document.createElement('div');
        if (eng.nnueFiles?.length) {
          const chips = eng.nnueFiles.map((n) => `
            <span class="nnue-chip">
              ${n.name} (${formatBytes(n.size)})
              <button type="button" data-del-nnue="${n.name}" style="border:none;background:none;color:var(--danger);cursor:pointer;padding:0 2px;font-weight:700;" title="Remove NNUE">x</button>
            </span>
          `).join('');
          nnueBox.innerHTML = `<div class="hint-text">Installed optional NNUE files:</div><div class="nnue-chip-list">${chips}</div>`;
          nnueBox.querySelectorAll('[data-del-nnue]').forEach((btn) => {
            btn.addEventListener('click', () => this.deleteNnue(eng.id, btn.dataset.delNnue));
          });
        } else {
          nnueBox.innerHTML = `<div class="hint-text">Optional NNUE: none loaded (Fairy-Stockfish uses built-in evaluation for Traditional Chess, or import any compatible <code>.nnue</code> network).</div>`;
        }
        card.appendChild(nnueBox);
      }

      listEl.appendChild(card);
    }

    section.appendChild(listEl);

    // Local Engine Files Import box
    const importBox = document.createElement('div');
    importBox.className = 'import-box';
    importBox.innerHTML = `
      <h4 style="margin:0 0 6px;font-size:0.96rem;">Import Local Engine Files</h4>
      <p class="hint-text" style="margin-bottom:12px;">If upstream GitHub/npm URLs change or you are offline, manually select your local <code>.js</code> + <code>.wasm</code> (plus optional <code>.worker.js</code> / <code>.nnue</code>) files to copy them into <code>./engines/</code>.</p>
      <div class="form-grid" style="margin-top:0;">
        <div class="form-field">
          <label for="import-name">Display Name (optional)</label>
          <input id="import-name" type="text" placeholder="e.g., My Stockfish Build">
        </div>
        <div class="form-field">
          <label for="import-type">Engine Protocol Type</label>
          <select id="import-type">
            <option value="stockfish">Stockfish Web Worker (.js + .wasm)</option>
            <option value="fairy">Fairy-Stockfish Emscripten (+ .worker.js)</option>
          </select>
        </div>
      </div>
      <div class="toggle-row" style="margin-top:10px;">
        <span style="font-size:0.84rem;font-weight:600;">Requires Multi-Threading (SharedArrayBuffer)</span>
        <input id="import-mt" type="checkbox">
      </div>
      <div style="margin-top:12px;">
        <input id="import-files-input" type="file" multiple accept=".js,.wasm,.nnue" class="hidden">
        <button id="btn-import-local" class="btn btn-sm btn-primary" type="button">Import Local Engine Files</button>
      </div>
    `;

    const fileInput = importBox.querySelector('#import-files-input');
    importBox.querySelector('#btn-import-local').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const name = importBox.querySelector('#import-name').value;
      const type = importBox.querySelector('#import-type').value;
      const mt = importBox.querySelector('#import-mt').checked;
      this.handleImportLocalEngine(e.target.files, type, mt, name);
      fileInput.value = '';
    });

    section.appendChild(importBox);
    this.el.appendChild(section);
  }
}
