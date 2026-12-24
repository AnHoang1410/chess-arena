/**
 * Shared BoardView component driven by RuleAdapter metadata.
 * - PC mode: click-to-move, drag-and-drop (pointer-events: none ghost), right-click arrows/highlights.
 * - Mobile mode: tap-to-move ONLY (drag disabled), 375ms long-press arrow drawing with vibrate + visual ring.
 * - SVG arrow overlay stored in logical coordinates so resizing/flipping keeps arrows aligned.
 */

export class BoardView {
  constructor(container, adapter, callbacks = {}) {
    this.container = container;
    this.adapter = adapter;
    this.callbacks = callbacks;

    this.layoutMode = 'pc'; // 'pc' | 'mobile'
    this.flipped = false;
    this.piecesRotated180 = false;
    this.interactionEnabled = true;

    this.selectedSquare = null;
    this.legalTargets = new Map(); // toSq -> move[]
    this.arrows = []; // { from, to }
    this.highlights = new Set(); // logical square ids
    this.previewArrow = null; // { from, to } | null

    this._dragState = null; // PC drag state
    this._rightArrowStart = null;
    this._mobilePress = null; // long-press state
    this._suppressNextTap = false;

    this._boundPointerDown = (e) => this._onPointerDown(e);
    this._boundPointerMove = (e) => this._onPointerMove(e);
    this._boundPointerUp = (e) => this._onPointerUp(e);
    this._boundPointerCancel = (e) => this._onPointerCancel(e);
    this._boundContextMenu = (e) => e.preventDefault();

    this._buildDom();
  }

  _buildDom() {
    const { rows, cols } = this.adapter.boardConfig;
    this.container.innerHTML = '';
    this.container.classList.add('board-frame');

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'board-grid';
    this.gridEl.style.setProperty('--cols', String(cols));
    this.gridEl.style.setProperty('--rows', String(rows));

    this.svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svgEl.classList.add('annotation-layer');
    this.svgEl.setAttribute('viewBox', `0 0 ${cols * 100} ${rows * 100}`);
    this.svgEl.setAttribute('preserveAspectRatio', 'none');

    this.container.appendChild(this.gridEl);
    this.container.appendChild(this.svgEl);

    this.container.addEventListener('pointerdown', this._boundPointerDown);
    window.addEventListener('pointermove', this._boundPointerMove);
    window.addEventListener('pointerup', this._boundPointerUp);
    window.addEventListener('pointercancel', this._boundPointerCancel);
    this.container.addEventListener('contextmenu', this._boundContextMenu);
  }

  destroy() {
    this._clearDragGhost();
    this._cancelMobileTimer();
    this.container.removeEventListener('pointerdown', this._boundPointerDown);
    window.removeEventListener('pointermove', this._boundPointerMove);
    window.removeEventListener('pointerup', this._boundPointerUp);
    window.removeEventListener('pointercancel', this._boundPointerCancel);
    this.container.removeEventListener('contextmenu', this._boundContextMenu);
  }

  setState({ layoutMode, flipped, piecesRotated180, interactionEnabled }) {
    if (layoutMode !== undefined && layoutMode !== this.layoutMode) {
      this.layoutMode = layoutMode;
      this._clearDragGhost();
      this._cancelMobileTimer();
      this._dragState = null;
      this._rightArrowStart = null;
      this.previewArrow = null;
    }
    if (flipped !== undefined) this.flipped = flipped;
    if (piecesRotated180 !== undefined) this.piecesRotated180 = piecesRotated180;
    if (interactionEnabled !== undefined) this.interactionEnabled = interactionEnabled;
    this.render();
  }

  clearSelection() {
    this.selectedSquare = null;
    this.legalTargets.clear();
  }

  clearAnnotations() {
    this.arrows = [];
    this.highlights.clear();
    this.previewArrow = null;
  }

  _squareToRC(sq) {
    const { files, rows } = this.adapter.boardConfig;
    const fIdx = files.indexOf(sq[0]);
    const rankNum = Number(sq.slice(1));
    if (fIdx < 0 || !Number.isInteger(rankNum)) return null;
    return [rows - rankNum, fIdx];
  }

  _squareCenter(sq) {
    const { rows, cols } = this.adapter.boardConfig;
    const rc = this._squareToRC(sq);
    if (!rc) return null;
    const [r, c] = rc;
    const vx = this.flipped ? cols - 1 - c : c;
    const vy = this.flipped ? rows - 1 - r : r;
    return [(vx + 0.5) * 100, (vy + 0.5) * 100];
  }

  _getSquareAtPoint(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) return null;
    const sqEl = el.closest?.('.square');
    if (!sqEl || !this.gridEl.contains(sqEl)) return null;
    return sqEl.dataset.square || null;
  }

  _getSquareEl(sq) {
    return this.gridEl.querySelector(`.square[data-square="${sq}"]`);
  }

  _toggleArrow(from, to) {
    if (!from || !to) return;
    if (from === to) {
      if (this.highlights.has(from)) this.highlights.delete(from);
      else this.highlights.add(from);
      return;
    }
    const idx = this.arrows.findIndex((a) => a.from === from && a.to === to);
    if (idx >= 0) this.arrows.splice(idx, 1);
    else this.arrows.push({ from, to });
  }

  _selectSquare(sq) {
    if (!this.interactionEnabled) return;
    const moves = this.adapter.getLegalMoves(sq);
    if (moves.length === 0) {
      // Allow selecting own piece even if pinned with no moves? Better to select only if belongs to active turn.
      const board = this.adapter.getBoardState();
      const rc = this._squareToRC(sq);
      const piece = rc ? board[rc[0]]?.[rc[1]] : null;
      if (piece && piece.color === this.adapter.getTurn()) {
        this.selectedSquare = sq;
        this.legalTargets.clear();
        this.render();
      } else {
        this.clearSelection();
        this.render();
      }
      return;
    }
    this.selectedSquare = sq;
    this.legalTargets.clear();
    for (const m of moves) {
      if (!this.legalTargets.has(m.to)) this.legalTargets.set(m.to, []);
      this.legalTargets.get(m.to).push(m);
    }
    this.render();
  }

  _attemptMove(from, to) {
    if (!this.interactionEnabled) return false;
    const moves = this.adapter.getLegalMoves(from).filter((m) => m.to === to);
    if (moves.length === 0) return false;
    this.clearSelection();
    this.callbacks.onMoveAttempt?.(from, to, moves);
    return true;
  }

  _clearDragGhost(dragState = this._dragState) {
    if (dragState?.ghostEl) {
      dragState.ghostEl.remove();
      dragState.ghostEl = null;
    }
    // Defensive sweep: a drag ghost must never outlive its drag, otherwise
    // every drop would leave a duplicate piece stuck on the board.
    document.querySelectorAll('.drag-ghost').forEach((el) => el.remove());
  }

  _cancelMobileTimer() {
    if (this._mobilePress?.timerId) {
      clearTimeout(this._mobilePress.timerId);
      this._mobilePress.timerId = null;
    }
    if (this._mobilePress?.originEl) {
      this._mobilePress.originEl.classList.remove('long-press-origin');
      this._mobilePress.originEl = null;
    }
  }

  _onPointerDown(e) {
    const sq = this._getSquareAtPoint(e.clientX, e.clientY);
    if (!sq) return;

    if (this.layoutMode === 'mobile') {
      if (!e.isPrimary) return;
      this._cancelMobileTimer();
      this.previewArrow = null;
      const originEl = this._getSquareEl(sq);
      const press = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        square: sq,
        originEl,
        longPressActive: false,
        timerId: null,
      };
      press.timerId = setTimeout(() => {
        if (this._mobilePress !== press) return;
        press.longPressActive = true;
        press.originEl?.classList.add('long-press-origin');
        try {
          if (typeof navigator.vibrate === 'function') navigator.vibrate(40);
        } catch {}
        this.previewArrow = { from: sq, to: sq };
        this._renderAnnotations();
      }, 375);
      this._mobilePress = press;
      return;
    }

    // PC Mode
    if (e.button === 2) {
      e.preventDefault();
      this._rightArrowStart = sq;
      this.previewArrow = { from: sq, to: sq };
      this._renderAnnotations();
      return;
    }

    if (e.button !== 0) return;

    // Left click on board clears all annotations
    if (this.arrows.length > 0 || this.highlights.size > 0) {
      this.clearAnnotations();
      this._renderAnnotations();
    }

    const board = this.adapter.getBoardState();
    const rc = this._squareToRC(sq);
    const piece = rc ? board[rc[0]]?.[rc[1]] : null;
    const isOwnPiece = Boolean(piece && piece.color === this.adapter.getTurn() && this.interactionEnabled);

    if (isOwnPiece) {
      this._dragState = {
        pointerId: e.pointerId,
        from: sq,
        piece,
        startX: e.clientX,
        startY: e.clientY,
        dragging: false,
        ghostEl: null,
        wasAlreadySelected: this.selectedSquare === sq,
      };
    } else {
      // Handle click to move or deselect
      if (this.selectedSquare && this.legalTargets.has(sq)) {
        this._attemptMove(this.selectedSquare, sq);
      } else {
        this.clearSelection();
        this.render();
      }
    }
  }

  _onPointerMove(e) {
    if (this.layoutMode === 'mobile') {
      const press = this._mobilePress;
      if (!press || e.pointerId !== press.pointerId) return;
      if (!press.longPressActive) {
        const dist = Math.hypot(e.clientX - press.startX, e.clientY - press.startY);
        if (dist > 10) {
          this._cancelMobileTimer();
          this._mobilePress = null;
        }
        return;
      }
      const targetSq = this._getSquareAtPoint(e.clientX, e.clientY);
      this.previewArrow = targetSq ? { from: press.square, to: targetSq } : null;
      this._renderAnnotations();
      return;
    }

    // PC right-click arrow preview
    if (this._rightArrowStart) {
      const targetSq = this._getSquareAtPoint(e.clientX, e.clientY);
      this.previewArrow = targetSq ? { from: this._rightArrowStart, to: targetSq } : null;
      this._renderAnnotations();
      return;
    }

    // PC left-click piece drag
    const drag = this._dragState;
    if (!drag || e.pointerId !== drag.pointerId) return;

    if (!drag.dragging) {
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (dist < 5) return;
      drag.dragging = true;
      this._selectSquare(drag.from);

      const sqRect = this._getSquareEl(drag.from)?.getBoundingClientRect();
      const size = sqRect ? sqRect.width * 0.96 : 64;
      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.style.width = `${size}px`;
      ghost.style.height = `${size}px`;
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
      ghost.innerHTML = this.adapter.getPieceSvg(drag.piece.color, drag.piece.type);
      document.body.appendChild(ghost);
      drag.ghostEl = ghost;

      const srcPiece = this._getSquareEl(drag.from)?.querySelector('.piece');
      srcPiece?.classList.add('drag-source-hidden');
    }

    if (drag.ghostEl) {
      drag.ghostEl.style.left = `${e.clientX}px`;
      drag.ghostEl.style.top = `${e.clientY}px`;
    }
  }

  _onPointerUp(e) {
    if (this.layoutMode === 'mobile') {
      const press = this._mobilePress;
      if (!press || e.pointerId !== press.pointerId) return;
      const wasLongPress = press.longPressActive;
      const originSq = press.square;
      this._cancelMobileTimer();
      this._mobilePress = null;

      if (wasLongPress) {
        const targetSq = this._getSquareAtPoint(e.clientX, e.clientY) || originSq;
        this.previewArrow = null;
        this._toggleArrow(originSq, targetSq);
        this.render();
        this._suppressNextTap = true;
        return;
      }

      if (this._suppressNextTap) {
        this._suppressNextTap = false;
        return;
      }

      // Normal tap: clear existing arrows & run tap-select / tap-move
      const hadAnnotations = this.arrows.length > 0 || this.highlights.size > 0;
      if (hadAnnotations) {
        this.clearAnnotations();
      }
      const sq = this._getSquareAtPoint(e.clientX, e.clientY) || originSq;
      this._handleTapSelection(sq, hadAnnotations);
      return;
    }

    // PC right-click release
    if (e.button === 2 && this._rightArrowStart) {
      const targetSq = this._getSquareAtPoint(e.clientX, e.clientY) || this._rightArrowStart;
      this._toggleArrow(this._rightArrowStart, targetSq);
      this._rightArrowStart = null;
      this.previewArrow = null;
      this.render();
      return;
    }

    // PC left-click release / drop
    const drag = this._dragState;
    if (!drag || e.pointerId !== drag.pointerId) return;
    this._dragState = null;

    if (drag.dragging) {
      // Pass the captured drag state explicitly: this._dragState is already
      // null here, so clearing via this._dragState would leave the ghost
      // element in the document as a duplicate piece at the drop point.
      this._clearDragGhost(drag);
      const targetSq = this._getSquareAtPoint(e.clientX, e.clientY);
      if (targetSq && targetSq !== drag.from && this._attemptMove(drag.from, targetSq)) {
        return;
      }
      // Invalid drop or dropped outside board: snap piece back cleanly
      this.render();
      return;
    }

    // Pure click on own piece
    if (drag.wasAlreadySelected) {
      this.clearSelection();
      this.render();
    } else {
      this._selectSquare(drag.from);
    }
  }

  _onPointerCancel(e) {
    if (this._mobilePress && e.pointerId === this._mobilePress.pointerId) {
      this._cancelMobileTimer();
      this._mobilePress = null;
      this.previewArrow = null;
      this._renderAnnotations();
    }
    if (this._dragState && e.pointerId === this._dragState.pointerId) {
      this._clearDragGhost();
      this._dragState = null;
      this.render();
    }
  }

  _handleTapSelection(sq, forceRender = false) {
    if (this.selectedSquare && this.selectedSquare === sq) {
      this.clearSelection();
      this.render();
      return;
    }
    if (this.selectedSquare && this.legalTargets.has(sq)) {
      this._attemptMove(this.selectedSquare, sq);
      return;
    }
    const board = this.adapter.getBoardState();
    const rc = this._squareToRC(sq);
    const piece = rc ? board[rc[0]]?.[rc[1]] : null;
    if (piece && piece.color === this.adapter.getTurn() && this.interactionEnabled) {
      this._selectSquare(sq);
    } else {
      this.clearSelection();
      if (forceRender || true) this.render();
    }
  }

  render() {
    const { rows, cols, files } = this.adapter.boardConfig;
    const board = this.adapter.getBoardState();
    const lastMove = this.adapter.getLastMove();
    const checkedKingSq = this.adapter.getCheckedKingSquare();

    this.gridEl.innerHTML = '';
    const frag = document.createDocumentFragment();

    for (let vRow = 0; vRow < rows; vRow += 1) {
      for (let vCol = 0; vCol < cols; vCol += 1) {
        const r = this.flipped ? rows - 1 - vRow : vRow;
        const c = this.flipped ? cols - 1 - vCol : vCol;
        const sq = `${files[c]}${rows - r}`;
        const isLight = (r + c) % 2 === 0;

        const sqEl = document.createElement('div');
        sqEl.className = `square ${isLight ? 'light' : 'dark'}`;
        sqEl.dataset.square = sq;

        if (lastMove && (lastMove.from === sq || lastMove.to === sq)) {
          sqEl.classList.add('last-move');
        }
        if (this.selectedSquare === sq) {
          sqEl.classList.add('selected');
        }
        if (this.highlights.has(sq)) {
          sqEl.classList.add('user-highlight');
        }
        if (checkedKingSq === sq) {
          sqEl.classList.add('in-check');
        }

        // Upright coordinates matching visual perspective
        if (vCol === 0) {
          const rankLbl = document.createElement('span');
          rankLbl.className = 'coord-rank';
          rankLbl.textContent = String(rows - r);
          sqEl.appendChild(rankLbl);
        }
        if (vRow === rows - 1) {
          const fileLbl = document.createElement('span');
          fileLbl.className = 'coord-file';
          fileLbl.textContent = files[c];
          sqEl.appendChild(fileLbl);
        }

        const piece = board[r]?.[c];
        if (piece) {
          const pEl = document.createElement('div');
          pEl.className = `piece${this.piecesRotated180 ? ' rotated-180' : ''}`;
          pEl.innerHTML = this.adapter.getPieceSvg(piece.color, piece.type);
          sqEl.appendChild(pEl);
        }

        if (this.legalTargets.has(sq)) {
          const legalForTarget = this.legalTargets.get(sq);
          const isCapture = Boolean(piece) || legalForTarget.some((m) => m.flags === 'e' || m.captured);
          const indicator = document.createElement('div');
          indicator.className = isCapture ? 'legal-ring' : 'legal-dot';
          sqEl.appendChild(indicator);
        }

        frag.appendChild(sqEl);
      }
    }

    this.gridEl.appendChild(frag);
    this._renderAnnotations();
  }

  _buildArrowSvg(from, to, opacity = 0.85) {
    if (from === to) {
      const center = this._squareCenter(from);
      if (!center) return '';
      return `<circle cx="${center[0]}" cy="${center[1]}" r="42" fill="none" stroke="rgba(245,158,11,${opacity})" stroke-width="8"/>`;
    }
    const p1 = this._squareCenter(from);
    const p2 = this._squareCenter(to);
    if (!p1 || !p2) return '';
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const len = Math.hypot(dx, dy);
    if (len < 10) return '';
    const ux = dx / len;
    const uy = dy / len;
    const startX = p1[0] + ux * 18;
    const startY = p1[1] + uy * 18;
    const tipX = p2[0] - ux * 8;
    const tipY = p2[1] - uy * 8;
    const baseLen = 30;
    const halfWidth = 17;
    const bx = tipX - ux * baseLen;
    const by = tipY - uy * baseLen;
    const px = -uy;
    const py = ux;

    const headPoints = [
      `${tipX.toFixed(1)},${tipY.toFixed(1)}`,
      `${(bx + px * halfWidth).toFixed(1)},${(by + py * halfWidth).toFixed(1)}`,
      `${(bx - px * halfWidth).toFixed(1)},${(by - py * halfWidth).toFixed(1)}`,
    ].join(' ');

    return `
      <line x1="${startX.toFixed(1)}" y1="${startY.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}"
        stroke="rgba(245,158,11,${opacity})" stroke-width="14" stroke-linecap="round"/>
      <polygon points="${headPoints}" fill="rgba(245,158,11,${opacity})"/>
    `;
  }

  _renderAnnotations() {
    let markup = '';
    for (const a of this.arrows) {
      markup += this._buildArrowSvg(a.from, a.to, 0.84);
    }
    if (this.previewArrow) {
      markup += this._buildArrowSvg(this.previewArrow.from, this.previewArrow.to, 0.52);
    }
    this.svgEl.innerHTML = markup;
  }
}
