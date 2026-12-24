/**
 * Local Offline Traditional Chess Rules Engine (ES Module).
 * Zero external dependencies. Full FIDE rules, SAN disambiguation, FEN validation,
 * threefold repetition (legal-EP normalized), 50-move rule, insufficient material.
 */

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES = 'abcdefgh';

const KNIGHT_DELTAS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1],
];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const KING_DIRS = [...BISHOP_DIRS, ...ROOK_DIRS];
const PIECE_LETTER = { p: '', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };

function sqToRC(sq) {
  if (typeof sq !== 'string' || sq.length !== 2) return null;
  const c = FILES.indexOf(sq[0]);
  const rank = Number(sq[1]);
  if (c < 0 || c > 7 || rank < 1 || rank > 8 || !Number.isInteger(rank)) return null;
  return [8 - rank, c];
}

function rcToSq(r, c) {
  return `${FILES[c]}${8 - r}`;
}

function inBounds(r, c) {
  return r >= 0 && r < 8 && c >= 0 && c < 8;
}

function opposite(color) {
  return color === 'w' ? 'b' : 'w';
}

function emptyBoard() {
  return Array.from({ length: 8 }, () => Array(8).fill(null));
}

function cloneBoard(board) {
  return board.map((row) => row.map((cell) => (cell ? { type: cell.type, color: cell.color } : null)));
}

function castlingString(castling) {
  let s = '';
  if (castling.K) s += 'K';
  if (castling.Q) s += 'Q';
  if (castling.k) s += 'k';
  if (castling.q) s += 'q';
  return s || '-';
}

export class Chess {
  constructor(fen = START_FEN) {
    this._board = emptyBoard();
    this._turn = 'w';
    this._castling = { K: true, Q: true, k: true, q: true };
    this._epSquare = null;
    this._halfmove = 0;
    this._fullmove = 1;
    this._history = [];
    this._positionCounts = new Map();
    this._startFen = fen;
    this.load(fen);
  }

  reset() {
    this.load(START_FEN);
  }

  load(fen) {
    if (typeof fen !== 'string') throw new Error('FEN must be a string.');
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4 || parts.length > 6) {
      throw new Error('Invalid FEN: expected 4 to 6 space-separated fields.');
    }
    const [placement, active, castleStr, epStr, halfStr = '0', fullStr = '1'] = parts;
    const ranks = placement.split('/');
    if (ranks.length !== 8) throw new Error('Invalid FEN: must have 8 ranks.');

    const board = emptyBoard();
    let whiteKings = 0;
    let blackKings = 0;

    for (let r = 0; r < 8; r += 1) {
      let c = 0;
      for (const ch of ranks[r]) {
        if (ch >= '1' && ch <= '8') {
          c += Number(ch);
        } else if ('pnbrqkPNBRQK'.includes(ch)) {
          if (c > 7) throw new Error(`Invalid FEN: rank ${8 - r} overflows.`);
          const color = ch === ch.toUpperCase() ? 'w' : 'b';
          const type = ch.toLowerCase();
          if (type === 'k') {
            if (color === 'w') whiteKings += 1;
            else blackKings += 1;
          }
          board[r][c] = { type, color };
          c += 1;
        } else {
          throw new Error(`Invalid FEN piece char: ${ch}`);
        }
      }
      if (c !== 8) throw new Error(`Invalid FEN: rank ${8 - r} does not total 8 squares.`);
    }

    if (whiteKings !== 1 || blackKings !== 1) {
      throw new Error('Invalid FEN: position must contain exactly one white and one black king.');
    }
    if (active !== 'w' && active !== 'b') throw new Error('Invalid FEN: active color must be w or b.');

    const castling = {
      K: castleStr.includes('K'),
      Q: castleStr.includes('Q'),
      k: castleStr.includes('k'),
      q: castleStr.includes('q'),
    };
    if (castleStr !== '-' && /[^KQkq]/.test(castleStr)) {
      throw new Error('Invalid FEN: malformed castling field.');
    }

    let epSquare = null;
    if (epStr !== '-') {
      if (!sqToRC(epStr)) throw new Error('Invalid FEN: malformed en passant square.');
      epSquare = epStr;
    }

    const halfmove = Number(halfStr);
    const fullmove = Number(fullStr);
    if (!Number.isInteger(halfmove) || halfmove < 0 || !Number.isInteger(fullmove) || fullmove < 1) {
      throw new Error('Invalid FEN: malformed move counters.');
    }

    this._board = board;
    this._turn = active;
    this._castling = castling;
    this._epSquare = epSquare;
    this._halfmove = halfmove;
    this._fullmove = fullmove;
    this._history = [];
    this._positionCounts = new Map();
    this._startFen = this.fen();
    const key = this._repetitionKey();
    this._positionCounts.set(key, 1);
    return true;
  }

  turn() {
    return this._turn;
  }

  startFen() {
    return this._startFen;
  }

  fen() {
    const rows = [];
    for (let r = 0; r < 8; r += 1) {
      let empty = 0;
      let str = '';
      for (let c = 0; c < 8; c += 1) {
        const p = this._board[r][c];
        if (!p) {
          empty += 1;
        } else {
          if (empty > 0) {
            str += String(empty);
            empty = 0;
          }
          str += p.color === 'w' ? p.type.toUpperCase() : p.type;
        }
      }
      if (empty > 0) str += String(empty);
      rows.push(str);
    }
    return `${rows.join('/')} ${this._turn} ${castlingString(this._castling)} ${this._epSquare || '-'} ${this._halfmove} ${this._fullmove}`;
  }

  board() {
    return cloneBoard(this._board);
  }

  get(sq) {
    const rc = sqToRC(sq);
    if (!rc) return null;
    const p = this._board[rc[0]][rc[1]];
    return p ? { type: p.type, color: p.color, square: sq } : null;
  }

  findKing(color) {
    for (let r = 0; r < 8; r += 1) {
      for (let c = 0; c < 8; c += 1) {
        const p = this._board[r][c];
        if (p && p.type === 'k' && p.color === color) return [r, c];
      }
    }
    return null;
  }

  getCheckedKingSquare(color = this._turn) {
    const krc = this.findKing(color);
    if (!krc) return null;
    return this._isSquareAttacked(krc[0], krc[1], opposite(color)) ? rcToSq(krc[0], krc[1]) : null;
  }

  _isSquareAttacked(r, c, byColor) {
    const b = this._board;

    // Pawns
    const pawnDir = byColor === 'w' ? 1 : -1;
    const pr = r + pawnDir;
    if (inBounds(pr, c - 1)) {
      const p = b[pr][c - 1];
      if (p && p.color === byColor && p.type === 'p') return true;
    }
    if (inBounds(pr, c + 1)) {
      const p = b[pr][c + 1];
      if (p && p.color === byColor && p.type === 'p') return true;
    }

    // Knights
    for (const [dr, dc] of KNIGHT_DELTAS) {
      const nr = r + dr;
      const nc = c + dc;
      if (inBounds(nr, nc)) {
        const p = b[nr][nc];
        if (p && p.color === byColor && p.type === 'n') return true;
      }
    }

    // Bishops / Queens
    for (const [dr, dc] of BISHOP_DIRS) {
      let nr = r + dr;
      let nc = c + dc;
      while (inBounds(nr, nc)) {
        const p = b[nr][nc];
        if (p) {
          if (p.color === byColor && (p.type === 'b' || p.type === 'q')) return true;
          break;
        }
        nr += dr;
        nc += dc;
      }
    }

    // Rooks / Queens
    for (const [dr, dc] of ROOK_DIRS) {
      let nr = r + dr;
      let nc = c + dc;
      while (inBounds(nr, nc)) {
        const p = b[nr][nc];
        if (p) {
          if (p.color === byColor && (p.type === 'r' || p.type === 'q')) return true;
          break;
        }
        nr += dr;
        nc += dc;
      }
    }

    // King
    for (const [dr, dc] of KING_DIRS) {
      const nr = r + dr;
      const nc = c + dc;
      if (inBounds(nr, nc)) {
        const p = b[nr][nc];
        if (p && p.color === byColor && p.type === 'k') return true;
      }
    }

    return false;
  }

  _isKingAttacked(color) {
    const krc = this.findKing(color);
    if (!krc) return true;
    return this._isSquareAttacked(krc[0], krc[1], opposite(color));
  }

  _generatePseudoMoves(color, onlySquare = null) {
    const moves = [];
    const b = this._board;
    const enemy = opposite(color);
    const epRC = this._epSquare ? sqToRC(this._epSquare) : null;

    for (let r = 0; r < 8; r += 1) {
      for (let c = 0; c < 8; c += 1) {
        const p = b[r][c];
        if (!p || p.color !== color) continue;
        const fromSq = rcToSq(r, c);
        if (onlySquare && fromSq !== onlySquare) continue;

        if (p.type === 'p') {
          const dir = color === 'w' ? -1 : 1;
          const startRank = color === 'w' ? 6 : 1;
          const promoRank = color === 'w' ? 0 : 7;

          const r1 = r + dir;
          if (inBounds(r1, c) && !b[r1][c]) {
            if (r1 === promoRank) {
              for (const promo of ['q', 'r', 'b', 'n']) {
                moves.push({ from: fromSq, to: rcToSq(r1, c), piece: 'p', color, flags: 'p', promotion: promo });
              }
            } else {
              moves.push({ from: fromSq, to: rcToSq(r1, c), piece: 'p', color, flags: 'n' });
              const r2 = r + dir * 2;
              if (r === startRank && inBounds(r2, c) && !b[r2][c]) {
                moves.push({ from: fromSq, to: rcToSq(r2, c), piece: 'p', color, flags: 'b' });
              }
            }
          }

          for (const dc of [-1, 1]) {
            const nc = c + dc;
            if (!inBounds(r1, nc)) continue;
            const target = b[r1][nc];
            if (target && target.color === enemy) {
              if (r1 === promoRank) {
                for (const promo of ['q', 'r', 'b', 'n']) {
                  moves.push({
                    from: fromSq, to: rcToSq(r1, nc), piece: 'p', color,
                    captured: target.type, flags: 'cp', promotion: promo,
                  });
                }
              } else {
                moves.push({
                  from: fromSq, to: rcToSq(r1, nc), piece: 'p', color,
                  captured: target.type, flags: 'c',
                });
              }
            } else if (epRC && epRC[0] === r1 && epRC[1] === nc) {
              moves.push({
                from: fromSq, to: this._epSquare, piece: 'p', color,
                captured: 'p', flags: 'e',
              });
            }
          }
        } else if (p.type === 'n') {
          for (const [dr, dc] of KNIGHT_DELTAS) {
            const nr = r + dr;
            const nc = c + dc;
            if (!inBounds(nr, nc)) continue;
            const target = b[nr][nc];
            if (!target) {
              moves.push({ from: fromSq, to: rcToSq(nr, nc), piece: 'n', color, flags: 'n' });
            } else if (target.color === enemy) {
              moves.push({ from: fromSq, to: rcToSq(nr, nc), piece: 'n', color, captured: target.type, flags: 'c' });
            }
          }
        } else if (p.type === 'b' || p.type === 'r' || p.type === 'q') {
          const dirs = p.type === 'b' ? BISHOP_DIRS : p.type === 'r' ? ROOK_DIRS : KING_DIRS;
          for (const [dr, dc] of dirs) {
            let nr = r + dr;
            let nc = c + dc;
            while (inBounds(nr, nc)) {
              const target = b[nr][nc];
              if (!target) {
                moves.push({ from: fromSq, to: rcToSq(nr, nc), piece: p.type, color, flags: 'n' });
              } else {
                if (target.color === enemy) {
                  moves.push({
                    from: fromSq, to: rcToSq(nr, nc), piece: p.type, color,
                    captured: target.type, flags: 'c',
                  });
                }
                break;
              }
              nr += dr;
              nc += dc;
            }
          }
        } else if (p.type === 'k') {
          for (const [dr, dc] of KING_DIRS) {
            const nr = r + dr;
            const nc = c + dc;
            if (!inBounds(nr, nc)) continue;
            const target = b[nr][nc];
            if (!target) {
              moves.push({ from: fromSq, to: rcToSq(nr, nc), piece: 'k', color, flags: 'n' });
            } else if (target.color === enemy) {
              moves.push({ from: fromSq, to: rcToSq(nr, nc), piece: 'k', color, captured: target.type, flags: 'c' });
            }
          }

          // Castling
          const homeRow = color === 'w' ? 7 : 0;
          if (r === homeRow && c === 4 && !this._isSquareAttacked(homeRow, 4, enemy)) {
            const kSide = color === 'w' ? this._castling.K : this._castling.k;
            const qSide = color === 'w' ? this._castling.Q : this._castling.q;
            if (
              kSide &&
              !b[homeRow][5] &&
              !b[homeRow][6] &&
              b[homeRow][7]?.type === 'r' &&
              b[homeRow][7]?.color === color &&
              !this._isSquareAttacked(homeRow, 5, enemy) &&
              !this._isSquareAttacked(homeRow, 6, enemy)
            ) {
              moves.push({ from: fromSq, to: rcToSq(homeRow, 6), piece: 'k', color, flags: 'k' });
            }
            if (
              qSide &&
              !b[homeRow][3] &&
              !b[homeRow][2] &&
              !b[homeRow][1] &&
              b[homeRow][0]?.type === 'r' &&
              b[homeRow][0]?.color === color &&
              !this._isSquareAttacked(homeRow, 3, enemy) &&
              !this._isSquareAttacked(homeRow, 2, enemy)
            ) {
              moves.push({ from: fromSq, to: rcToSq(homeRow, 2), piece: 'k', color, flags: 'q' });
            }
          }
        }
      }
    }

    return moves;
  }

  _applyRaw(move) {
    const [fr, fc] = sqToRC(move.from);
    const [tr, tc] = sqToRC(move.to);
    const b = this._board;
    const moving = b[fr][fc];
    const snapshot = {
      move,
      fromPiece: moving ? { ...moving } : null,
      toPiece: b[tr][tc] ? { ...b[tr][tc] } : null,
      epCaptured: null,
      epCapturedRC: null,
      rookFromRC: null,
      rookToRC: null,
      castling: { ...this._castling },
      epSquare: this._epSquare,
      halfmove: this._halfmove,
      fullmove: this._fullmove,
      turn: this._turn,
    };

    b[fr][fc] = null;
    b[tr][tc] = {
      type: move.promotion || moving.type,
      color: moving.color,
    };

    if (move.flags === 'e') {
      const capR = moving.color === 'w' ? tr + 1 : tr - 1;
      snapshot.epCaptured = b[capR][tc] ? { ...b[capR][tc] } : null;
      snapshot.epCapturedRC = [capR, tc];
      b[capR][tc] = null;
    } else if (move.flags === 'k') {
      snapshot.rookFromRC = [fr, 7];
      snapshot.rookToRC = [fr, 5];
      b[fr][5] = b[fr][7];
      b[fr][7] = null;
    } else if (move.flags === 'q') {
      snapshot.rookFromRC = [fr, 0];
      snapshot.rookToRC = [fr, 3];
      b[fr][3] = b[fr][0];
      b[fr][0] = null;
    }

    // Update castling rights
    if (moving.type === 'k') {
      if (moving.color === 'w') {
        this._castling.K = false;
        this._castling.Q = false;
      } else {
        this._castling.k = false;
        this._castling.q = false;
      }
    }
    if (move.from === 'h1' || move.to === 'h1') this._castling.K = false;
    if (move.from === 'a1' || move.to === 'a1') this._castling.Q = false;
    if (move.from === 'h8' || move.to === 'h8') this._castling.k = false;
    if (move.from === 'a8' || move.to === 'a8') this._castling.q = false;

    // En passant target
    if (move.flags === 'b') {
      const skippedR = (fr + tr) / 2;
      this._epSquare = rcToSq(skippedR, fc);
    } else {
      this._epSquare = null;
    }

    // Clocks & turn
    if (moving.type === 'p' || move.captured) {
      this._halfmove = 0;
    } else {
      this._halfmove += 1;
    }
    if (this._turn === 'b') this._fullmove += 1;
    this._turn = opposite(this._turn);

    return snapshot;
  }

  _undoRaw(snapshot) {
    const [fr, fc] = sqToRC(snapshot.move.from);
    const [tr, tc] = sqToRC(snapshot.move.to);
    const b = this._board;

    b[fr][fc] = snapshot.fromPiece;
    b[tr][tc] = snapshot.toPiece;

    if (snapshot.epCapturedRC) {
      const [er, ec] = snapshot.epCapturedRC;
      b[er][ec] = snapshot.epCaptured;
    }
    if (snapshot.rookFromRC && snapshot.rookToRC) {
      const [rfr, rfc] = snapshot.rookFromRC;
      const [rtr, rtc] = snapshot.rookToRC;
      b[rfr][rfc] = b[rtr][rtc];
      b[rtr][rtc] = null;
    }

    this._castling = snapshot.castling;
    this._epSquare = snapshot.epSquare;
    this._halfmove = snapshot.halfmove;
    this._fullmove = snapshot.fullmove;
    this._turn = snapshot.turn;
  }

  _legalMovesInternal(onlySquare = null) {
    const color = this._turn;
    const pseudo = this._generatePseudoMoves(color, onlySquare);
    const legal = [];
    for (const m of pseudo) {
      const snap = this._applyRaw(m);
      const illegal = this._isKingAttacked(color);
      this._undoRaw(snap);
      if (!illegal) legal.push(m);
    }
    return legal;
  }

  _hasLegalEnPassant() {
    if (!this._epSquare) return false;
    const moves = this._legalMovesInternal();
    return moves.some((m) => m.flags === 'e');
  }

  _repetitionKey() {
    const parts = this.fen().split(' ');
    const ep = this._hasLegalEnPassant() ? parts[3] : '-';
    return `${parts[0]} ${parts[1]} ${parts[2]} ${ep}`;
  }

  _formatSan(move, allLegal) {
    let base = '';
    if (move.flags === 'k') {
      base = 'O-O';
    } else if (move.flags === 'q') {
      base = 'O-O-O';
    } else {
      const isCapture = Boolean(move.captured);
      if (move.piece === 'p') {
        if (isCapture) base += move.from[0];
      } else {
        base += PIECE_LETTER[move.piece];
        const ambiguous = allLegal.filter(
          (other) =>
            other.piece === move.piece &&
            other.to === move.to &&
            other.from !== move.from
        );
        if (ambiguous.length > 0) {
          const sameFile = ambiguous.some((o) => o.from[0] === move.from[0]);
          const sameRank = ambiguous.some((o) => o.from[1] === move.from[1]);
          if (!sameFile) {
            base += move.from[0];
          } else if (!sameRank) {
            base += move.from[1];
          } else {
            base += move.from;
          }
        }
      }
      if (isCapture) base += 'x';
      base += move.to;
      if (move.promotion) base += `=${move.promotion.toUpperCase()}`;
    }

    const snap = this._applyRaw(move);
    const enemyInCheck = this._isKingAttacked(this._turn);
    let suffix = '';
    if (enemyInCheck) {
      const enemyMoves = this._legalMovesInternal();
      suffix = enemyMoves.length === 0 ? '#' : '+';
    }
    this._undoRaw(snap);
    return `${base}${suffix}`;
  }

  moves({ square = null, verbose = false } = {}) {
    const allLegal = this._legalMovesInternal();
    const filtered = square ? allLegal.filter((m) => m.from === square) : allLegal;
    if (!verbose) {
      return filtered.map((m) => this._formatSan(m, allLegal));
    }
    return filtered.map((m) => ({
      ...m,
      lan: `${m.from}${m.to}${m.promotion || ''}`,
      san: this._formatSan(m, allLegal),
    }));
  }

  move(input) {
    const allLegal = this._legalMovesInternal();
    let chosen = null;

    if (typeof input === 'string') {
      const trimmed = input.trim();
      const uciMatch = /^([a-h][1-8])([a-h][1-8])([qrbnQRBN])?$/.exec(trimmed);
      if (uciMatch) {
        const from = uciMatch[1];
        const to = uciMatch[2];
        const promo = uciMatch[3] ? uciMatch[3].toLowerCase() : undefined;
        chosen = allLegal.find(
          (m) => m.from === from && m.to === to && (m.promotion || undefined) === promo
        ) || (promo ? null : allLegal.find((m) => m.from === from && m.to === to && m.promotion === 'q'));
      } else {
        const normalized = trimmed.replace(/[+#!?]+$/g, '');
        chosen = allLegal.find((m) => {
          const san = this._formatSan(m, allLegal).replace(/[+#]+$/g, '');
          return san === normalized || san.replace(/x/g, '') === normalized.replace(/x/g, '');
        });
      }
    } else if (input && typeof input === 'object') {
      const from = String(input.from || '').toLowerCase();
      const to = String(input.to || '').toLowerCase();
      const promo = input.promotion ? String(input.promotion).toLowerCase() : undefined;
      chosen = allLegal.find(
        (m) => m.from === from && m.to === to && (m.promotion || undefined) === promo
      ) || null;
    }

    if (!chosen) return null;

    const san = this._formatSan(chosen, allLegal);
    const lan = `${chosen.from}${chosen.to}${chosen.promotion || ''}`;
    const snap = this._applyRaw(chosen);
    const key = this._repetitionKey();
    this._positionCounts.set(key, (this._positionCounts.get(key) || 0) + 1);

    const record = {
      ...chosen,
      san,
      lan,
      fenAfter: this.fen(),
      repetitionKey: key,
      snapshot: snap,
    };
    this._history.push(record);
    return {
      from: record.from,
      to: record.to,
      piece: record.piece,
      color: record.color,
      captured: record.captured || null,
      flags: record.flags,
      promotion: record.promotion || null,
      san: record.san,
      lan: record.lan,
    };
  }

  undo() {
    const last = this._history.pop();
    if (!last) return null;
    const count = this._positionCounts.get(last.repetitionKey) || 1;
    if (count <= 1) this._positionCounts.delete(last.repetitionKey);
    else this._positionCounts.set(last.repetitionKey, count - 1);
    this._undoRaw(last.snapshot);
    return {
      from: last.from,
      to: last.to,
      piece: last.piece,
      color: last.color,
      captured: last.captured || null,
      flags: last.flags,
      promotion: last.promotion || null,
      san: last.san,
      lan: last.lan,
    };
  }

  history({ verbose = false } = {}) {
    if (!verbose) return this._history.map((h) => h.san);
    return this._history.map((h) => ({
      from: h.from,
      to: h.to,
      piece: h.piece,
      color: h.color,
      captured: h.captured || null,
      flags: h.flags,
      promotion: h.promotion || null,
      san: h.san,
      lan: h.lan,
    }));
  }

  inCheck() {
    return this._isKingAttacked(this._turn);
  }

  isCheck() {
    return this.inCheck();
  }

  isCheckmate() {
    return this.inCheck() && this._legalMovesInternal().length === 0;
  }

  isStalemate() {
    return !this.inCheck() && this._legalMovesInternal().length === 0;
  }

  isFiftyMoveRule() {
    return this._halfmove >= 100;
  }

  isThreefoldRepetition() {
    const key = this._repetitionKey();
    return (this._positionCounts.get(key) || 0) >= 3;
  }

  isInsufficientMaterial() {
    const minors = [];
    for (let r = 0; r < 8; r += 1) {
      for (let c = 0; c < 8; c += 1) {
        const p = this._board[r][c];
        if (!p || p.type === 'k') continue;
        if (p.type === 'p' || p.type === 'r' || p.type === 'q') return false;
        minors.push({ type: p.type, color: p.color, squareColor: (r + c) % 2 });
      }
    }
    if (minors.length <= 1) return true;
    if (
      minors.length === 2 &&
      minors[0].type === 'b' &&
      minors[1].type === 'b' &&
      minors[0].squareColor === minors[1].squareColor
    ) {
      return true;
    }
    return false;
  }

  isDraw() {
    return this.isStalemate() || this.isFiftyMoveRule() || this.isThreefoldRepetition() || this.isInsufficientMaterial();
  }

  isGameOver() {
    return this.isCheckmate() || this.isDraw();
  }
}

export default Chess;
