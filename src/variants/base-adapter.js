/**
 * RuleAdapter contract for all chess modes and future variants.
 * Future variants (e.g., anime ability chess with HP, mana, cooldowns, VFX)
 * extend this class without modifying BoardView or core UI controllers.
 */

export class RuleAdapter {
  constructor() {
    this.id = 'base';
    this.metadata = {
      name: 'Base Variant',
      shortName: 'Base',
      description: '',
      status: 'in_development',
    };
    this.boardConfig = {
      rows: 8,
      cols: 8,
      files: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      ranks: ['8', '7', '6', '5', '4', '3', '2', '1'],
      pieceSet: {},
    };
  }

  initState(_options = {}) {
    throw new Error('RuleAdapter.initState() must be implemented.');
  }

  getBoardState() {
    throw new Error('RuleAdapter.getBoardState() must be implemented.');
  }

  getLegalMoves(_square) {
    throw new Error('RuleAdapter.getLegalMoves() must be implemented.');
  }

  applyMove(_move) {
    throw new Error('RuleAdapter.applyMove() must be implemented.');
  }

  undoMove() {
    throw new Error('RuleAdapter.undoMove() must be implemented.');
  }

  getGameStatus() {
    throw new Error('RuleAdapter.getGameStatus() must be implemented.');
  }

  getTurn() {
    throw new Error('RuleAdapter.getTurn() must be implemented.');
  }

  exportFEN() {
    throw new Error('RuleAdapter.exportFEN() must be implemented.');
  }

  exportState() {
    return { fen: this.exportFEN(), turn: this.getTurn() };
  }

  exportPositionForEngine() {
    return { startFen: null, moves: [], fen: this.exportFEN(), turn: this.getTurn() };
  }

  getHistory() {
    return [];
  }

  getLastMove() {
    return null;
  }

  getCheckedKingSquare() {
    return null;
  }

  isPromotionMove(_from, _to) {
    return false;
  }

  getPieceSvg(_color, _type) {
    return '';
  }

  // Optional extension hooks for ability/anime chess variants
  getPieceAbilities(_square) {
    return [];
  }

  triggerAbility(_abilityId, _payload) {
    return { ok: false, reason: 'Abilities not enabled in this mode.' };
  }

  getResources() {
    return null;
  }

  getCooldowns() {
    return {};
  }

  drainVfxEvents() {
    return [];
  }
}
