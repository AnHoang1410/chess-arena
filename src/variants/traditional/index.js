/**
 * Traditional Chess RuleAdapter backed by offline ./vendor/chess.js.
 */

import { Chess, START_FEN } from '../../../vendor/chess.js';
import { RuleAdapter } from '../base-adapter.js';
import { TRADITIONAL_PIECE_SET } from './pieces.js';

export class TraditionalChessAdapter extends RuleAdapter {
  constructor() {
    super();
    this.id = 'traditional';
    this.metadata = {
      name: 'Traditional Chess',
      shortName: 'Traditional',
      description: 'Classic 8x8 FIDE rules with Stockfish 19 and Fairy-Stockfish support.',
      status: 'ready',
      uciVariant: 'chess',
    };
    this.boardConfig = {
      rows: 8,
      cols: 8,
      files: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      ranks: ['8', '7', '6', '5', '4', '3', '2', '1'],
      pieceSet: TRADITIONAL_PIECE_SET,
    };
    this._chess = new Chess(START_FEN);
    this._resignedBy = null;
  }

  initState(options = {}) {
    const fen = options.fen || START_FEN;
    this._chess = new Chess(fen);
    this._resignedBy = null;
  }

  resign(color = this.getTurn()) {
    if (this.getGameStatus().over) return false;
    this._resignedBy = color;
    return true;
  }

  getBoardState() {
    return this._chess.board();
  }

  getLegalMoves(square = null) {
    if (this._resignedBy) return [];
    return this._chess.moves({ square, verbose: true });
  }

  isPromotionMove(from, to) {
    if (this._resignedBy) return false;
    const moves = this._chess.moves({ square: from, verbose: true });
    return moves.some((m) => m.to === to && Boolean(m.promotion));
  }

  applyMove(move) {
    if (this._resignedBy) return null;
    return this._chess.move(move);
  }

  undoMove() {
    if (this._resignedBy) {
      this._resignedBy = null;
      return { restoredFromResign: true };
    }
    return this._chess.undo();
  }

  getTurn() {
    return this._chess.turn();
  }

  getGameStatus() {
    if (this._resignedBy) {
      const winner = this._resignedBy === 'w' ? 'Black' : 'White';
      const loser = this._resignedBy === 'w' ? 'White' : 'Black';
      return {
        over: true,
        result: this._resignedBy === 'w' ? '0-1' : '1-0',
        reason: 'resignation',
        winner: this._resignedBy === 'w' ? 'b' : 'w',
        inCheck: false,
        label: `${loser} resigned. ${winner} wins!`,
      };
    }

    const inCheck = this._chess.inCheck();
    if (this._chess.isCheckmate()) {
      const winnerColor = this._chess.turn() === 'w' ? 'b' : 'w';
      const winnerName = winnerColor === 'w' ? 'White' : 'Black';
      return {
        over: true,
        result: winnerColor === 'w' ? '1-0' : '0-1',
        reason: 'checkmate',
        winner: winnerColor,
        inCheck: true,
        label: `Checkmate! ${winnerName} wins.`,
      };
    }
    if (this._chess.isStalemate()) {
      return {
        over: true,
        result: '1/2-1/2',
        reason: 'stalemate',
        winner: null,
        inCheck: false,
        label: 'Draw by stalemate.',
      };
    }
    if (this._chess.isThreefoldRepetition()) {
      return {
        over: true,
        result: '1/2-1/2',
        reason: 'threefold',
        winner: null,
        inCheck: false,
        label: 'Draw by threefold repetition.',
      };
    }
    if (this._chess.isFiftyMoveRule()) {
      return {
        over: true,
        result: '1/2-1/2',
        reason: 'fifty_move',
        winner: null,
        inCheck: false,
        label: 'Draw by 50-move rule.',
      };
    }
    if (this._chess.isInsufficientMaterial()) {
      return {
        over: true,
        result: '1/2-1/2',
        reason: 'insufficient_material',
        winner: null,
        inCheck: false,
        label: 'Draw by insufficient material.',
      };
    }

    const side = this._chess.turn() === 'w' ? 'White' : 'Black';
    return {
      over: false,
      result: '*',
      reason: null,
      winner: null,
      inCheck,
      label: inCheck ? `${side} to move (Check!)` : `${side} to move`,
    };
  }

  exportFEN() {
    return this._chess.fen();
  }

  exportState() {
    return {
      fen: this._chess.fen(),
      turn: this._chess.turn(),
      history: this.getHistory(),
      status: this.getGameStatus(),
    };
  }

  exportPositionForEngine() {
    const startFen = this._chess.startFen();
    const moves = this._chess.history({ verbose: true }).map((m) => m.lan);
    return {
      startFen: startFen === START_FEN ? 'startpos' : startFen,
      moves,
      fen: this._chess.fen(),
      turn: this._chess.turn(),
    };
  }

  getHistory() {
    return this._chess.history({ verbose: true });
  }

  getLastMove() {
    const hist = this._chess.history({ verbose: true });
    return hist.length > 0 ? hist[hist.length - 1] : null;
  }

  getCheckedKingSquare() {
    return this._chess.getCheckedKingSquare(this._chess.turn());
  }

  getPieceSvg(color, type) {
    return this.boardConfig.pieceSet[color]?.[type] || '';
  }

  /**
   * Helper for displaying Engine Lines in SAN when possible.
   */
  uciPvToSan(uciMoves = []) {
    try {
      const temp = new Chess(this._chess.fen());
      const sans = [];
      for (const lan of uciMoves.slice(0, 10)) {
        const res = temp.move(lan);
        if (!res) break;
        sans.push(res.san);
      }
      return sans;
    } catch {
      return uciMoves.slice(0, 10);
    }
  }
}

export const traditionalVariantRegistration = {
  id: 'traditional',
  categoryId: 'traditional',
  name: 'Traditional Chess',
  description: 'Standard 8x8 chess with full FIDE rules.',
  status: 'ready',
  modes: {
    ai: 'ready',
    local: 'ready',
    multiplayer: 'in_development',
  },
  createAdapter: () => new TraditionalChessAdapter(),
};
