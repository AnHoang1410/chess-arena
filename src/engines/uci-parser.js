/**
 * UCI protocol parser for options before `uciok`, `info` / MultiPV lines,
 * and `bestmove` responses.
 */

export function parseUciOptionLine(line) {
  if (!line.startsWith('option name ')) return null;
  const rest = line.slice('option name '.length);
  const typeIdx = rest.indexOf(' type ');
  if (typeIdx < 0) return null;

  const name = rest.slice(0, typeIdx).trim();
  const tail = rest.slice(typeIdx + ' type '.length).trim();
  const tokens = tail.split(/\s+/);
  const type = tokens[0];
  const option = {
    name,
    type,
    default: null,
    min: null,
    max: null,
    vars: [],
  };

  let i = 1;
  while (i < tokens.length) {
    const key = tokens[i];
    if (key === 'default') {
      const vals = [];
      i += 1;
      while (i < tokens.length && !['min', 'max', 'var'].includes(tokens[i])) {
        vals.push(tokens[i]);
        i += 1;
      }
      const joined = vals.join(' ');
      if (type === 'spin') option.default = Number(joined);
      else if (type === 'check') option.default = joined === 'true';
      else option.default = joined === '<empty>' ? '' : joined;
    } else if (key === 'min') {
      option.min = Number(tokens[i + 1]);
      i += 2;
    } else if (key === 'max') {
      option.max = Number(tokens[i + 1]);
      i += 2;
    } else if (key === 'var') {
      const vals = [];
      i += 1;
      while (i < tokens.length && tokens[i] !== 'var') {
        vals.push(tokens[i]);
        i += 1;
      }
      option.vars.push(vals.join(' '));
    } else {
      i += 1;
    }
  }

  return option;
}

export function parseUciInfoLine(line) {
  if (!line.startsWith('info ')) return null;
  if (line.startsWith('info string ')) {
    const msg = line.slice('info string '.length);
    return {
      isString: true,
      string: msg,
      isCritical: msg.toUpperCase().includes('CRITICAL ERROR'),
    };
  }

  if (line.includes(' lowerbound ') || line.includes(' upperbound ')) {
    return null;
  }

  const pvMatch = /\bpv\s+(.+)$/.exec(line);
  if (!pvMatch) return null;

  const depthMatch = /\bdepth\s+(\d+)/.exec(line);
  const seldepthMatch = /\bseldepth\s+(\d+)/.exec(line);
  const multipvMatch = /\bmultipv\s+(\d+)/.exec(line);
  const scoreMatch = /\bscore\s+(cp|mate)\s+(-?\d+)/.exec(line);
  const nodesMatch = /\bnodes\s+(\d+)/.exec(line);
  const npsMatch = /\bnps\s+(\d+)/.exec(line);

  return {
    isString: false,
    depth: depthMatch ? Number(depthMatch[1]) : 0,
    seldepth: seldepthMatch ? Number(seldepthMatch[1]) : 0,
    multipv: multipvMatch ? Number(multipvMatch[1]) : 1,
    scoreType: scoreMatch ? scoreMatch[1] : 'cp',
    scoreValue: scoreMatch ? Number(scoreMatch[2]) : 0,
    nodes: nodesMatch ? Number(nodesMatch[1]) : 0,
    nps: npsMatch ? Number(npsMatch[1]) : 0,
    pv: pvMatch[1].trim().split(/\s+/).filter(Boolean),
  };
}

export function parseBestMoveLine(line) {
  if (!line.startsWith('bestmove ')) return null;
  const parts = line.trim().split(/\s+/);
  const bestMove = parts[1] || '(none)';
  const ponderIdx = parts.indexOf('ponder');
  const ponder = ponderIdx >= 0 && parts[ponderIdx + 1] ? parts[ponderIdx + 1] : null;
  return {
    bestMove: bestMove === '(none)' || bestMove === '0000' ? null : bestMove,
    ponder,
  };
}

export function buildPositionCommand(positionState) {
  if (positionState?.startFen === 'startpos' && Array.isArray(positionState.moves)) {
    return positionState.moves.length > 0
      ? `position startpos moves ${positionState.moves.join(' ')}`
      : 'position startpos';
  }
  if (positionState?.startFen && Array.isArray(positionState.moves) && positionState.moves.length > 0) {
    return `position fen ${positionState.startFen} moves ${positionState.moves.join(' ')}`;
  }
  return `position fen ${positionState.fen}`;
}

export function formatEvalScore(scoreType, scoreValue, sideToMove = 'w') {
  const signFactor = sideToMove === 'b' ? -1 : 1;
  const normalized = scoreValue * signFactor;
  if (scoreType === 'mate') {
    if (normalized === 0) return 'M0';
    return normalized > 0 ? `+M${normalized}` : `-M${Math.abs(normalized)}`;
  }
  const pawns = normalized / 100;
  return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(2)}`;
}
