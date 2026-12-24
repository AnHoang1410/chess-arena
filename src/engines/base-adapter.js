/**
 * EngineAdapter contract for Stockfish 19, Fairy-Stockfish,
 * or future custom AI bots designed for ability chess variants.
 */

export class EngineAdapter {
  constructor(engineMeta) {
    this.meta = engineMeta;
    this.capabilities = {
      name: engineMeta?.name || 'Unknown Engine',
      author: '',
      options: new Map(),
      multiThreaded: Boolean(engineMeta?.multiThreaded),
      requiresCOI: Boolean(engineMeta?.requiresCOI),
      runtimeMode: 'worker',
    };
  }

  async init(_config = {}) {
    throw new Error('EngineAdapter.init() must be implemented.');
  }

  getCapabilities() {
    return this.capabilities;
  }

  async configure(_options = {}) {
    throw new Error('EngineAdapter.configure() must be implemented.');
  }

  async requestMove(_positionState, _limits, _onInfo) {
    throw new Error('EngineAdapter.requestMove() must be implemented.');
  }

  async analyze(_positionState, _limits, _onInfo) {
    throw new Error('EngineAdapter.analyze() must be implemented.');
  }

  async stop() {
    throw new Error('EngineAdapter.stop() must be implemented.');
  }

  dispose() {
    throw new Error('EngineAdapter.dispose() must be implemented.');
  }
}
