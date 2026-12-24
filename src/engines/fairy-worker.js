/**
 * Dedicated Web Worker wrapper for fairy-stockfish-nnue.wasm (Emscripten MODULARIZE build).
 * Loads stockfish.js via importScripts, initializes pthread worker locating,
 * and mounts optional .nnue files into Emscripten virtual FS.
 */

let engineInstance = null;

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  if (msg.type === 'init') {
    try {
      const baseUrl = msg.baseUrl.endsWith('/') ? msg.baseUrl : `${msg.baseUrl}/`;
      const entryUrl = msg.entryUrl;
      self.importScripts(entryUrl);
      if (typeof self.Stockfish !== 'function') {
        throw new Error('Loaded Fairy-Stockfish script did not expose Stockfish() factory.');
      }
      engineInstance = await self.Stockfish({
        locateFile: (file) => `${baseUrl}${file}`,
      });

      if (typeof engineInstance.addMessageListener === 'function') {
        engineInstance.addMessageListener((line) => {
          self.postMessage({ type: 'line', line: String(line) });
        });
      }

      if (msg.nnueUrl && msg.nnueFileName && engineInstance.FS) {
        const resp = await fetch(msg.nnueUrl, { cache: 'force-cache' });
        if (!resp.ok) throw new Error(`Failed to fetch NNUE file (${resp.status})`);
        const bytes = new Uint8Array(await resp.arrayBuffer());
        engineInstance.FS.writeFile(`/${msg.nnueFileName}`, bytes);
        self.postMessage({ type: 'nnue_loaded', fileName: msg.nnueFileName });
      }

      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'error', message: err?.message || String(err) });
    }
  } else if (msg.type === 'cmd') {
    if (engineInstance && typeof engineInstance.postMessage === 'function') {
      engineInstance.postMessage(msg.cmd);
    }
  } else if (msg.type === 'dispose') {
    if (engineInstance) {
      try { engineInstance.postMessage?.('quit'); } catch {}
      try { engineInstance.terminate?.(); } catch {}
      engineInstance = null;
    }
    self.close();
  }
};
