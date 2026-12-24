/**
 * Chess Arena main application controller.
 * Connects VariantRegistry, RuleAdapter, EngineAdapter, BoardView, Settings, and Engine Manager.
 */

import { variantRegistry } from './core/registry.js';
import {
  loadSettings,
  saveSettings,
  applyThemeAndLayout,
  resolveEffectiveLayout,
  watchAutoLayoutChange,
} from './core/settings.js';
import {
  fetchEnginesStatus,
  getEngineById,
  getRecommendedEngineId,
  isCrossOriginIsolated,
} from './core/engine-catalog.js';
import { soundEngine } from './core/audio.js';
import { traditionalVariantRegistration } from './variants/traditional/index.js';
import { variationPlaceholderRegistration } from './variants/variations-placeholder/index.js';
import { StockfishAdapter } from './engines/stockfish-adapter.js';
import { FairyStockfishAdapter } from './engines/fairy-adapter.js';
import { formatEvalScore } from './engines/uci-parser.js';
import { BoardView } from './ui/board-view.js';
import { ICONS, hydrateStaticIcons } from './ui/icons.js';
import { showToast, showModal, showPromotionModal } from './ui/modals.js';
import { EngineManagerPanel } from './ui/engine-manager.js';
import { renderAiSettingsForm } from './ui/ai-settings-panel.js';

// Register categories & variants
variantRegistry.registerCategory({
  id: 'traditional',
  name: 'Traditional Chess',
  description: 'Classic 8x8 chess rules with local two-player and offline Stockfish/Fairy-Stockfish AI.',
  status: 'ready',
  order: 1,
});
variantRegistry.registerCategory({
  id: 'variation',
  name: 'Variation',
  description: 'Upcoming custom variants and anime-style ability rules built on the same modular engine.',
  status: 'in_development',
  order: 2,
});
variantRegistry.registerVariant(traditionalVariantRegistration);
variantRegistry.registerVariant(variationPlaceholderRegistration);

const state = {
  settings: loadSettings(),
  effectiveLayout: 'pc',
  route: 'menu', // 'menu' | 'game' | 'settings' | 'dev'
  settingsTab: 'general', // 'general' | 'engines' | 'ai'
  devInfo: null,
  engines: [],

  // Active match state
  variantId: 'traditional',
  playMode: null, // 'ai' | 'local'
  adapter: null,
  boardView: null,
  playerColor: 'w',
  manualFlip: false,
  matchAiConfig: null,

  // Live Engine state
  engineAdapter: null,
  engineCapabilities: null,
  activeEngineId: '',
  activeNnueName: '',
  isAiThinking: false,
  isAnalyzing: false,
  searchGen: 0,
  pvLines: new Map(), // multipv index -> parsed info
  pvSideToMove: 'w',
  engineError: '',
  gameOverNotified: false,
};

const viewRoot = document.getElementById('view-root');
const headerContext = document.getElementById('header-context');
const btnHome = document.getElementById('btn-home');
const btnTheme = document.getElementById('btn-theme');
const btnSound = document.getElementById('btn-sound');
const btnSettings = document.getElementById('btn-global-settings');
const btnMatchSettings = document.getElementById('btn-match-settings');

let engineManagerPanel = null;

function updateChromeButtons() {
  btnTheme.innerHTML = state.settings.theme === 'dark' ? ICONS.sun : ICONS.moon;
  btnTheme.title = state.settings.theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
  soundEngine.enabled = Boolean(state.settings.soundEnabled);
  btnSound.innerHTML = soundEngine.enabled ? ICONS.volume : ICONS.mute;
  btnSound.title = soundEngine.enabled ? 'Mute Sound' : 'Unmute Sound';
  btnMatchSettings.classList.toggle('hidden', !(state.route === 'game' && state.playMode === 'ai'));
}

async function refreshEngineCatalog() {
  try {
    const data = await fetchEnginesStatus();
    state.engines = data.engines || [];
    const installed = state.engines.filter((e) => e.installed);
    if (
      !state.settings.ai.engineId ||
      !installed.some((e) => e.id === state.settings.ai.engineId)
    ) {
      state.settings.ai.engineId = getRecommendedEngineId(
        state.engines,
        state.effectiveLayout === 'mobile'
      );
      saveSettings(state.settings);
    }
  } catch {
    state.engines = [];
  }
}

function createEngineAdapterInstance(meta) {
  if (meta.adapterType === 'fairy') return new FairyStockfishAdapter(meta);
  return new StockfishAdapter(meta);
}

function disposeActiveEngine({ invalidateSearch = true } = {}) {
  // Bumping searchGen cancels any in-flight engine turn. Callers that are
  // themselves part of the current engine turn (ensureEngineReady respawning
  // the engine) must pass invalidateSearch: false, otherwise the turn that
  // asked for the engine would see its generation change after loading and
  // silently give up, leaving the UI stuck on "Loading chess engine...".
  if (invalidateSearch) state.searchGen += 1;
  state.isAiThinking = false;
  state.isAnalyzing = false;
  if (state.engineAdapter) {
    try { state.engineAdapter.dispose(); } catch {}
    state.engineAdapter = null;
    state.engineCapabilities = null;
    state.activeEngineId = '';
    state.activeNnueName = '';
  }
}

async function ensureEngineReady(aiCfg) {
  const installed = state.engines.filter((e) => e.installed);
  if (installed.length === 0) {
    throw new Error('No chess engine installed yet. Open Settings -> Engine Manager to install one.');
  }

  let targetMeta = getEngineById(aiCfg.engineId, installed);
  if (!targetMeta) {
    const fallbackId = getRecommendedEngineId(state.engines, state.effectiveLayout === 'mobile');
    targetMeta = getEngineById(fallbackId, installed);
    if (targetMeta) aiCfg.engineId = targetMeta.id;
  }
  if (!targetMeta) throw new Error('Selected engine is not installed.');
  if (targetMeta.requiresCOI && !isCrossOriginIsolated()) {
    throw new Error(`${targetMeta.name} needs SharedArrayBuffer (crossOriginIsolated). Select a Single-Threaded engine or restart with start.bat / start.command.`);
  }

  const desiredNnue = targetMeta.supportsExternalNnue ? (aiCfg.nnueFileName || '') : '';
  const needsRespawn =
    !state.engineAdapter ||
    state.activeEngineId !== targetMeta.id ||
    state.activeNnueName !== desiredNnue;

  if (needsRespawn) {
    disposeActiveEngine({ invalidateSearch: false });
    state.engineError = '';
    const isLargeEngine = (targetMeta.approxBytes || 0) > 50 * 1024 * 1024;
    updateGameStatusUi(
      isLargeEngine
        ? 'Loading chess engine... (first load of the full engine can take a minute)'
        : 'Loading chess engine...'
    );
    const instance = createEngineAdapterInstance(targetMeta);
    let caps;
    try {
      caps = await instance.init({
        nnueFileName: desiredNnue,
        onCriticalError: (msg) => {
          state.engineError = msg;
          showToast(`Engine Error: ${msg}`, 'error', 6000);
          updateGameStatusUi();
        },
      });
    } catch (err) {
      try { instance.dispose(); } catch {}
      throw err;
    }
    state.engineAdapter = instance;
    state.engineCapabilities = caps;
    state.activeEngineId = targetMeta.id;
    state.activeNnueName = desiredNnue;
  }

  await state.engineAdapter.configure({
    threads: aiCfg.threads,
    hash: aiCfg.hash,
    multiPV: aiCfg.multiPV,
    skillLevel: aiCfg.skillLevel,
    limitStrength: aiCfg.limitStrength,
    elo: aiCfg.elo,
    variant: state.adapter?.metadata?.uciVariant || 'chess',
  });

  state.engineError = '';
}

function getEffectiveFlipAndRotation() {
  if (!state.adapter) return { flipped: false, piecesRotated180: false };
  const turn = state.adapter.getTurn();
  if (state.playMode === 'local') {
    if (state.effectiveLayout === 'mobile') {
      // Mobile Local 2-Player: Board stays FIXED (White bottom, Black top); ALL pieces rotate by turn!
      return {
        flipped: false,
        piecesRotated180: turn === 'b',
      };
    }
    // PC Local 2-Player: Entire board flips to active side; all pieces remain upright (0deg)!
    return {
      flipped: turn === 'b',
      piecesRotated180: false,
    };
  }
  // vs AI: oriented toward player color, toggleable via manual Flip Board button
  const baseFlipped = state.playerColor === 'b';
  return {
    flipped: state.manualFlip ? !baseFlipped : baseFlipped,
    piecesRotated180: false,
  };
}

function isHumanTurn() {
  if (!state.adapter) return false;
  if (state.adapter.getGameStatus().over) return false;
  if (state.playMode === 'local') return true;
  return state.adapter.getTurn() === state.playerColor;
}

function syncBoardOrientationAndInteractivity() {
  if (!state.boardView || !state.adapter) return;
  const { flipped, piecesRotated180 } = getEffectiveFlipAndRotation();
  state.boardView.setState({
    layoutMode: state.effectiveLayout,
    flipped,
    piecesRotated180,
    interactionEnabled: isHumanTurn() && !state.isAiThinking,
  });
  updatePlayerStrips();
}

function navigateTo(route, options = {}) {
  if (route !== 'game') {
    disposeActiveEngine();
    if (state.boardView) {
      state.boardView.destroy();
      state.boardView = null;
    }
    state.playMode = null;
  }

  state.route = route;
  if (route === 'settings' && options.tab) {
    state.settingsTab = options.tab;
  }
  if (route === 'dev') {
    state.devInfo = options.info || { title: 'In Development', message: 'This mode is currently under development.' };
  }
  updateChromeButtons();
  renderCurrentView();
}

function startMatch(variantId, playMode) {
  const reg = variantRegistry.getVariant(variantId);
  if (!reg || reg.status !== 'ready' || reg.modes?.[playMode] !== 'ready') {
    navigateTo('dev', {
      info: {
        title: `${reg?.name || 'Mode'} — In Development`,
        message: 'This game mode is scheduled for a future update. Only the navigation shell is active right now.',
      },
    });
    return;
  }

  disposeActiveEngine();
  state.variantId = variantId;
  state.playMode = playMode;
  state.adapter = reg.createAdapter();
  state.adapter.initState();
  state.manualFlip = false;
  state.pvLines.clear();
  state.engineError = '';
  state.gameOverNotified = false;

  if (playMode === 'ai') {
    state.matchAiConfig = structuredClone(state.settings.ai);
    if (state.matchAiConfig.playerColor === 'random') {
      state.playerColor = Math.random() < 0.5 ? 'w' : 'b';
    } else {
      state.playerColor = state.matchAiConfig.playerColor === 'black' ? 'b' : 'w';
    }
  } else {
    state.matchAiConfig = null;
    state.playerColor = 'w';
  }

  state.route = 'game';
  updateChromeButtons();
  renderGameView();

  if (playMode === 'ai') {
    scheduleEngineTurnOrAnalysis();
  }
}

function startNewGameInCurrentMode() {
  if (!state.adapter) return;
  state.searchGen += 1;
  state.isAiThinking = false;
  state.isAnalyzing = false;
  state.engineAdapter?.stop().catch(() => {});
  state.adapter.initState();
  state.manualFlip = false;
  state.pvLines.clear();
  state.engineError = '';
  state.gameOverNotified = false;
  state.boardView?.clearSelection();
  state.boardView?.clearAnnotations();

  if (state.playMode === 'ai') {
    const cfg = state.matchAiConfig || state.settings.ai;
    if (cfg.playerColor === 'random') state.playerColor = Math.random() < 0.5 ? 'w' : 'b';
    else state.playerColor = cfg.playerColor === 'black' ? 'b' : 'w';
  }

  syncBoardOrientationAndInteractivity();
  updateMoveListUi();
  updateEngineLinesUi();
  updateGameStatusUi();

  if (state.playMode === 'ai') {
    scheduleEngineTurnOrAnalysis();
  }
}

function playMoveSound(moveObj) {
  const status = state.adapter.getGameStatus();
  if (status.over) soundEngine.playGameOver();
  else if (status.inCheck) soundEngine.playCheck();
  else if (moveObj.flags === 'k' || moveObj.flags === 'q') soundEngine.playCastle();
  else if (moveObj.captured) soundEngine.playCapture();
  else soundEngine.playMove();
}

async function handleHumanMoveAttempt(from, to, candidateMoves) {
  if (!state.adapter || !isHumanTurn() || state.isAiThinking) return;

  let chosenPromo = undefined;
  if (state.adapter.isPromotionMove(from, to)) {
    const isMobileLocalBlack =
      state.playMode === 'local' &&
      state.effectiveLayout === 'mobile' &&
      state.adapter.getTurn() === 'b';
    const picked = await showPromotionModal(state.adapter, state.adapter.getTurn(), isMobileLocalBlack);
    if (!picked) {
      state.boardView?.render();
      return;
    }
    chosenPromo = picked;
  }

  // Cancel any background analysis before applying player move
  if (state.isAnalyzing && state.engineAdapter) {
    state.searchGen += 1;
    state.isAnalyzing = false;
    await state.engineAdapter.stop();
  }

  const moveInput = chosenPromo ? { from, to, promotion: chosenPromo } : { from, to };
  const applied = state.adapter.applyMove(moveInput);
  if (!applied) {
    state.boardView?.render();
    return;
  }

  state.pvLines.clear();
  playMoveSound(applied);
  syncBoardOrientationAndInteractivity();
  updateMoveListUi();
  updateEngineLinesUi();
  updateGameStatusUi();
  maybeShowGameOverModal();

  if (state.playMode === 'ai' && !state.adapter.getGameStatus().over) {
    scheduleEngineTurnOrAnalysis();
  }
}

async function scheduleEngineTurnOrAnalysis() {
  if (state.route !== 'game' || state.playMode !== 'ai' || !state.adapter) return;
  const status = state.adapter.getGameStatus();
  if (status.over) return;

  const myGen = ++state.searchGen;
  const aiCfg = state.matchAiConfig;
  const isAiTurn = state.adapter.getTurn() !== state.playerColor;

  if (!isAiTurn && !aiCfg.showEngineLines) {
    state.isAiThinking = false;
    state.isAnalyzing = false;
    syncBoardOrientationAndInteractivity();
    updateGameStatusUi();
    return;
  }

  try {
    if (isAiTurn) {
      state.isAiThinking = true;
      state.isAnalyzing = false;
    } else {
      state.isAnalyzing = true;
      state.isAiThinking = false;
    }
    syncBoardOrientationAndInteractivity();
    updateGameStatusUi(isAiTurn ? 'AI is preparing engine...' : 'Analyzing position...');

    await ensureEngineReady(aiCfg);
    if (myGen !== state.searchGen || state.route !== 'game') return;

    const posState = state.adapter.exportPositionForEngine();
    state.pvSideToMove = posState.turn;
    state.pvLines.clear();
    updateEngineLinesUi();

    const onInfo = (info) => {
      if (myGen !== state.searchGen) return;
      state.pvLines.set(info.multipv || 1, info);
      updateEngineLinesUi();
    };

    if (isAiTurn) {
      updateGameStatusUi('AI is thinking...');
      const res = await state.engineAdapter.requestMove(
        posState,
        {
          mode: aiCfg.searchLimitMode,
          moveTimeSec: aiCfg.moveTimeSec,
          depth: aiCfg.depth,
        },
        onInfo
      );
      if (myGen !== state.searchGen || state.route !== 'game') return;

      state.isAiThinking = false;
      if (!res?.cancelled && res?.bestMove) {
        const applied = state.adapter.applyMove(res.bestMove);
        if (applied) {
          playMoveSound(applied);
        }
      }
      syncBoardOrientationAndInteractivity();
      updateMoveListUi();
      updateGameStatusUi();
      maybeShowGameOverModal();

      // If Engine Lines enabled, analyze player's new position gently
      if (aiCfg.showEngineLines && !state.adapter.getGameStatus().over) {
        scheduleEngineTurnOrAnalysis();
      }
    } else {
      updateGameStatusUi();
      await state.engineAdapter.analyze(posState, { depth: 18 }, onInfo);
      if (myGen === state.searchGen) {
        state.isAnalyzing = false;
      }
    }
  } catch (err) {
    if (myGen !== state.searchGen) return;
    state.isAiThinking = false;
    state.isAnalyzing = false;
    state.engineError = err.message;
    syncBoardOrientationAndInteractivity();
    updateGameStatusUi();
    showToast(err.message, 'error', 5000);
  }
}

async function handleUndo() {
  if (!state.adapter) return;
  const history = state.adapter.getHistory();
  if (history.length === 0 && !state.adapter.getGameStatus().over) return;

  state.searchGen += 1;
  const wasThinking = state.isAiThinking;
  state.isAiThinking = false;
  state.isAnalyzing = false;
  if (state.engineAdapter) {
    await state.engineAdapter.stop();
  }

  state.gameOverNotified = false;
  if (state.playMode === 'ai') {
    if (wasThinking || state.adapter.getTurn() !== state.playerColor) {
      // Undo player's last move (AI hasn't completed its reply yet)
      state.adapter.undoMove();
    } else {
      // Undo AI move + player move pair
      state.adapter.undoMove();
      if (state.adapter.getHistory().length > 0 && state.adapter.getTurn() !== state.playerColor) {
        state.adapter.undoMove();
      }
    }
  } else {
    state.adapter.undoMove();
  }

  state.pvLines.clear();
  state.boardView?.clearSelection();
  syncBoardOrientationAndInteractivity();
  updateMoveListUi();
  updateEngineLinesUi();
  updateGameStatusUi();

  if (state.playMode === 'ai' && !state.adapter.getGameStatus().over) {
    scheduleEngineTurnOrAnalysis();
  }
}

async function handleResign() {
  if (!state.adapter || state.adapter.getGameStatus().over) return;
  const confirm = await showModal({
    title: 'Resign Game?',
    bodyHtml: '<p class="hint-text" style="font-size:0.9rem;">Are you sure you want to resign the current game?</p>',
    actions: [
      { label: 'Keep Playing', value: false },
      { label: 'Resign', value: true, className: 'btn-danger' },
    ],
  });
  if (!confirm) return;

  state.searchGen += 1;
  state.isAiThinking = false;
  state.isAnalyzing = false;
  await state.engineAdapter?.stop();

  const resignColor = state.playMode === 'ai' ? state.playerColor : state.adapter.getTurn();
  state.adapter.resign(resignColor);
  soundEngine.playGameOver();
  syncBoardOrientationAndInteractivity();
  updateGameStatusUi();
  maybeShowGameOverModal();
}

function maybeShowGameOverModal() {
  if (!state.adapter) return;
  const st = state.adapter.getGameStatus();
  if (!st.over || state.gameOverNotified) return;
  state.gameOverNotified = true;
  showModal({
    title: 'Game Over',
    bodyHtml: `<p style="font-size:1rem;font-weight:650;margin:6px 0 0;">${st.label}</p>`,
    actions: [
      { label: 'Close', value: 'close' },
      { label: 'New Game', value: 'new', className: 'btn-primary' },
    ],
  }).then((choice) => {
    if (choice === 'new') startNewGameInCurrentMode();
  });
}

async function applyLiveMatchAiChange(key, value, reRenderModalFn) {
  state.matchAiConfig[key] = value;
  state.settings.ai[key] = value;
  saveSettings(state.settings);

  if (key === 'showEngineLines') {
    updateEngineLinesSectionVisibility();
  }
  if (reRenderModalFn) reRenderModalFn();

  if (state.route === 'game' && state.playMode === 'ai' && !state.adapter.getGameStatus().over) {
    // Reconfigure without losing the game: stop -> setoption -> readyok -> sync FEN -> resume
    state.searchGen += 1;
    state.isAiThinking = false;
    state.isAnalyzing = false;
    try {
      await state.engineAdapter?.stop();
      await scheduleEngineTurnOrAnalysis();
      if (reRenderModalFn && state.engineCapabilities) reRenderModalFn();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }
}

function openInGameAiSettingsModal() {
  if (state.route !== 'game' || state.playMode !== 'ai') return;
  const root = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';

  const dialog = document.createElement('div');
  dialog.className = 'modal-dialog wide';
  dialog.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
      <h3 style="margin:0;">In-Game AI Settings</h3>
      <button class="btn btn-sm" id="btn-close-live-ai">Close</button>
    </div>
    <p class="hint-text" style="margin:0 0 12px;">Changes apply immediately without losing the current game. Active searches are stopped, updated options are sent, and the position is re-synced.</p>
    <div id="live-ai-form-root"></div>
  `;

  const formRoot = dialog.querySelector('#live-ai-form-root');
  const renderForm = () => {
    const installed = state.engines.filter((e) => e.installed);
    renderAiSettingsForm({
      container: formRoot,
      aiConfig: state.matchAiConfig,
      installedEngines: installed,
      activeCapabilities: state.engineCapabilities,
      isInGame: true,
      onGoToEngineManager: () => {
        backdrop.remove();
        navigateTo('settings', { tab: 'engines' });
      },
      onChange: (key, val, needsRerender) => {
        applyLiveMatchAiChange(key, val, needsRerender ? renderForm : null);
      },
    });
  };

  renderForm();
  dialog.querySelector('#btn-close-live-ai').addEventListener('click', () => backdrop.remove());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.remove();
  });

  backdrop.appendChild(dialog);
  root.appendChild(backdrop);
}

/* ==================== VIEW RENDERERS ==================== */

function renderCurrentView() {
  if (state.route === 'menu') renderMenuView();
  else if (state.route === 'game') renderGameView();
  else if (state.route === 'settings') renderSettingsView();
  else if (state.route === 'dev') renderDevPlaceholderView();
}

function renderMenuView() {
  headerContext.textContent = 'Offline WebAssembly Suite';
  const installedCount = state.engines.filter((e) => e.installed).length;
  const coi = isCrossOriginIsolated();
  const tree = variantRegistry.getNavigationTree();

  viewRoot.innerHTML = '';

  const hero = document.createElement('section');
  hero.className = 'menu-hero';
  hero.innerHTML = `
    <div>
      <h1>Play Chess Directly in Your Browser</h1>
      <p>Run Stockfish 19 and Fairy-Stockfish WebAssembly locally with full offline support, responsive PC and Mobile controls, tactical arrow drawing, and an extensible variant architecture.</p>
      <div class="diag-strip" style="margin:12px 0 0;">
        <span class="badge ${coi ? 'badge-ready' : 'badge-danger'}">COI: ${coi ? 'Active' : 'Inactive'}</span>
        <span class="badge ${installedCount > 0 ? 'badge-ready' : 'badge-dev'}">Engines Installed: ${installedCount}</span>
        <span class="badge badge-info">Layout: ${state.effectiveLayout.toUpperCase()} (${state.settings.layoutMode})</span>
      </div>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;">
      <button id="hero-open-engines" class="btn btn-primary">${installedCount > 0 ? 'Manage Engines' : 'Install Chess Engine'}</button>
    </div>
  `;
  hero.querySelector('#hero-open-engines').addEventListener('click', () => {
    navigateTo('settings', { tab: 'engines' });
  });
  viewRoot.appendChild(hero);

  const grid = document.createElement('div');
  grid.className = 'category-grid';

  for (const cat of tree) {
    const card = document.createElement('section');
    card.className = 'category-card';
    const catBadge = cat.status === 'ready'
      ? `<span class="badge badge-ready">Ready</span>`
      : `<span class="badge badge-dev">In Development</span>`;
    card.innerHTML = `
      <div>
        <div class="category-header">
          <h2 class="category-title">${cat.name}</h2>
          ${catBadge}
        </div>
        <p class="category-desc" style="margin-top:6px;">${cat.description}</p>
      </div>
    `;

    const modeList = document.createElement('div');
    modeList.className = 'mode-list';
    const variant = cat.variants[0];

    const subModes = [
      { key: 'ai', title: 'vs AI', sub: 'Play against local Stockfish 19 or Fairy-Stockfish engine.' },
      { key: 'local', title: 'Local 2-Player', sub: 'Pass-and-play on one device with smart PC/Mobile rotation.' },
      { key: 'multiplayer', title: 'Multiplayer', sub: 'Online room matchmaking and live clock sync.' },
    ];

    for (const sm of subModes) {
      const modeStatus = cat.status === 'in_development' ? 'in_development' : (variant?.modes?.[sm.key] || 'in_development');
      const isReady = modeStatus === 'ready';
      const btn = document.createElement('button');
      btn.className = `mode-btn${isReady ? '' : ' is-dev'}`;
      btn.innerHTML = `
        <div class="mode-btn-main">
          <span class="mode-btn-title">${sm.title}</span>
          <span class="mode-btn-sub">${isReady ? sm.sub : 'Planned feature (currently unavailable).'}</span>
        </div>
        <span class="badge ${isReady ? 'badge-ready' : 'badge-dev'}">${isReady ? 'Play' : 'In Development'}</span>
      `;
      btn.addEventListener('click', () => {
        if (!isReady) {
          navigateTo('dev', {
            info: {
              title: `${cat.name} — ${sm.title}`,
              message: `${cat.name} (${sm.title}) is currently marked In Development. Online multiplayer and custom anime-style ability variants are intentionally not simulated yet.`,
            },
          });
        } else {
          startMatch(variant.id, sm.key);
        }
      });
      modeList.appendChild(btn);
    }

    card.appendChild(modeList);
    grid.appendChild(card);
  }

  viewRoot.appendChild(grid);
}

function renderDevPlaceholderView() {
  headerContext.textContent = 'In Development';
  const info = state.devInfo || { title: 'In Development', message: 'Coming soon.' };
  viewRoot.innerHTML = `
    <div class="status-card">
      <div style="width:52px;height:52px;margin:0 auto;display:flex;align-items:center;justify-content:center;border-radius:14px;background:var(--warn-soft);color:var(--warn);">
        ${ICONS.wrench}
      </div>
      <h2>${info.title}</h2>
      <div style="margin-bottom:14px;"><span class="badge badge-dev">In Development</span></div>
      <p>${info.message}</p>
      <button id="btn-back-home" class="btn btn-primary">Back to Main Menu</button>
    </div>
  `;
  viewRoot.querySelector('#btn-back-home').addEventListener('click', () => navigateTo('menu'));
}

function renderGameView() {
  const modeLabel = state.playMode === 'ai' ? 'vs AI' : 'Local 2-Player';
  headerContext.textContent = `Traditional Chess • ${modeLabel}`;

  viewRoot.innerHTML = `
    <div class="game-layout">
      <div class="board-column">
        <div id="strip-top" class="player-strip"></div>
        <div id="board-mount"></div>
        <div id="strip-bottom" class="player-strip"></div>
        <div class="hint-text" style="text-align:center;max-width:640px;">
          ${state.effectiveLayout === 'mobile'
            ? 'Mobile Controls: Tap piece to move (drag disabled). Long-press (~375ms) any square to draw arrows.'
            : 'PC Controls: Click or drag pieces. Right-click drag to draw arrows; right-click square to highlight; left-click to clear.'}
        </div>
      </div>

      <aside class="side-panel">
        <div class="panel-card">
          <div class="panel-header">
            <h3 class="panel-title">${modeLabel} Match</h3>
            <span class="badge badge-info">${state.effectiveLayout.toUpperCase()}</span>
          </div>
          <div id="game-status-banner" class="game-status-banner"></div>
          <div id="engine-error-box"></div>
          <div class="action-row">
            <button id="btn-undo" class="btn btn-sm">${ICONS.undo}<span>Undo</span></button>
            <button id="btn-flip" class="btn btn-sm">${ICONS.flip}<span>Flip Board</span></button>
            <button id="btn-new-game" class="btn btn-sm btn-primary">${ICONS.plus}<span>New Game</span></button>
            <button id="btn-resign" class="btn btn-sm btn-danger">${ICONS.flag}<span>Resign</span></button>
          </div>
          ${state.playMode === 'ai' ? `
            <div class="toggle-row" style="margin-top:10px;">
              <span style="font-size:0.83rem;font-weight:600;">Show Engine Lines</span>
              <input id="toggle-quick-lines" type="checkbox" ${state.matchAiConfig?.showEngineLines ? 'checked' : ''}>
            </div>
          ` : ''}
        </div>

        <div id="engine-lines-card" class="panel-card ${state.playMode === 'ai' && state.matchAiConfig?.showEngineLines ? '' : 'hidden'}">
          <div class="panel-header">
            <h3 class="panel-title">Engine Lines</h3>
            <span class="hint-text" style="margin:0;">White's view • MultiPV ${state.matchAiConfig?.multiPV || 1}</span>
          </div>
          <div id="engine-lines-body" class="engine-lines-box"></div>
        </div>

        <div class="panel-card">
          <div class="panel-header">
            <h3 class="panel-title">Move List</h3>
            <span id="move-count-label" class="hint-text" style="margin:0;">0 plies</span>
          </div>
          <div id="move-list-scroll" class="move-list-scroll"></div>
        </div>
      </aside>
    </div>
  `;

  const mount = viewRoot.querySelector('#board-mount');
  state.boardView = new BoardView(mount, state.adapter, {
    onMoveAttempt: (from, to, moves) => handleHumanMoveAttempt(from, to, moves),
  });

  viewRoot.querySelector('#btn-undo').addEventListener('click', handleUndo);
  viewRoot.querySelector('#btn-new-game').addEventListener('click', startNewGameInCurrentMode);
  viewRoot.querySelector('#btn-resign').addEventListener('click', handleResign);

  const flipBtn = viewRoot.querySelector('#btn-flip');
  flipBtn.disabled = state.playMode === 'local';
  flipBtn.title = state.playMode === 'local'
    ? 'Board rotation is automatic in Local 2-Player mode.'
    : 'Flip board orientation';
  flipBtn.addEventListener('click', () => {
    state.manualFlip = !state.manualFlip;
    syncBoardOrientationAndInteractivity();
  });

  const quickLines = viewRoot.querySelector('#toggle-quick-lines');
  if (quickLines) {
    quickLines.addEventListener('change', (e) => {
      applyLiveMatchAiChange('showEngineLines', e.target.checked, null);
    });
  }

  syncBoardOrientationAndInteractivity();
  updateMoveListUi();
  updateEngineLinesUi();
  updateGameStatusUi();
}

function updatePlayerStrips() {
  const topEl = document.getElementById('strip-top');
  const bottomEl = document.getElementById('strip-bottom');
  if (!topEl || !bottomEl || !state.adapter) return;

  const { flipped } = getEffectiveFlipAndRotation();
  const topColor = flipped ? 'w' : 'b';
  const bottomColor = flipped ? 'b' : 'w';
  const turn = state.adapter.getTurn();
  const over = state.adapter.getGameStatus().over;

  const describe = (color) => {
    const colorName = color === 'w' ? 'White' : 'Black';
    if (state.playMode === 'local') {
      return { name: colorName, meta: 'Local Player' };
    }
    if (color === state.playerColor) return { name: `You (${colorName})`, meta: 'Human' };
    const engMeta = getEngineById(state.matchAiConfig?.engineId, state.engines);
    return {
      name: engMeta ? `${engMeta.name}` : `AI (${colorName})`,
      meta: state.matchAiConfig?.limitStrength
        ? `UCI_Elo ${state.matchAiConfig.elo}`
        : `Skill ${state.matchAiConfig?.skillLevel ?? 10}`,
    };
  };

  const renderStrip = (el, color) => {
    const info = describe(color);
    el.className = `player-strip${turn === color && !over ? ' active-turn' : ''}`;
    el.innerHTML = `
      <div class="player-strip-info">
        <span class="turn-dot ${color === 'w' ? 'white' : 'black'}"></span>
        <div>
          <div class="player-name">${info.name}</div>
          <div class="player-meta">${info.meta}</div>
        </div>
      </div>
      <span class="badge ${turn === color && !over ? 'badge-info' : ''}" style="${turn === color && !over ? '' : 'opacity:0.4;'}">
        ${turn === color && !over ? 'Turn' : 'Wait'}
      </span>
    `;
  };

  renderStrip(topEl, topColor);
  renderStrip(bottomEl, bottomColor);
}

function updateGameStatusUi(customMessage = '') {
  const banner = document.getElementById('game-status-banner');
  const errBox = document.getElementById('engine-error-box');
  if (!banner || !state.adapter) return;

  const st = state.adapter.getGameStatus();
  banner.className = 'game-status-banner';
  if (customMessage) {
    banner.classList.add('thinking');
    banner.textContent = customMessage;
  } else if (st.over) {
    banner.classList.add('gameover');
    banner.textContent = st.label;
  } else if (st.inCheck) {
    banner.classList.add('check');
    banner.textContent = st.label;
  } else {
    banner.textContent = st.label;
  }

  if (errBox) {
    if (state.engineError) {
      errBox.innerHTML = `<div class="alert-box alert-danger" style="margin:8px 0 0;font-size:0.8rem;">${state.engineError}</div>`;
    } else {
      errBox.innerHTML = '';
    }
  }
}

function updateMoveListUi() {
  const scroll = document.getElementById('move-list-scroll');
  const countLbl = document.getElementById('move-count-label');
  if (!scroll || !state.adapter) return;

  const hist = state.adapter.getHistory();
  if (countLbl) countLbl.textContent = `${hist.length} ${hist.length === 1 ? 'ply' : 'plies'}`;

  if (hist.length === 0) {
    scroll.innerHTML = `<div class="move-empty">No moves yet. Make your first move!</div>`;
    return;
  }

  let rowsHtml = '';
  for (let i = 0; i < hist.length; i += 2) {
    const moveNo = i / 2 + 1;
    const w = hist[i];
    const b = hist[i + 1];
    const wLatest = i === hist.length - 1 ? 'move-san-latest' : '';
    const bLatest = i + 1 === hist.length - 1 ? 'move-san-latest' : '';
    rowsHtml += `
      <tr>
        <td class="move-num">${moveNo}.</td>
        <td class="${wLatest}">${w?.san || ''}</td>
        <td class="${bLatest}">${b?.san || ''}</td>
      </tr>
    `;
  }
  scroll.innerHTML = `<table class="move-table"><tbody>${rowsHtml}</tbody></table>`;
  scroll.scrollTop = scroll.scrollHeight;
}

function updateEngineLinesSectionVisibility() {
  const card = document.getElementById('engine-lines-card');
  const quick = document.getElementById('toggle-quick-lines');
  if (card) {
    card.classList.toggle('hidden', !(state.playMode === 'ai' && state.matchAiConfig?.showEngineLines));
  }
  if (quick) {
    quick.checked = Boolean(state.matchAiConfig?.showEngineLines);
  }
}

function updateEngineLinesUi() {
  const body = document.getElementById('engine-lines-body');
  if (!body) return;
  const entries = Array.from(state.pvLines.entries()).sort((a, b) => a[0] - b[0]);
  if (entries.length === 0) {
    body.innerHTML = `<div class="hint-text">Waiting for engine analysis lines...</div>`;
    return;
  }
  body.innerHTML = entries.map(([idx, info]) => {
    const scoreStr = formatEvalScore(info.scoreType, info.scoreValue, state.pvSideToMove);
    const scoreCls = scoreStr.startsWith('+') ? 'pos' : scoreStr.startsWith('-') ? 'neg' : '';
    const sanMoves = state.adapter.uciPvToSan ? state.adapter.uciPvToSan(info.pv) : info.pv.slice(0, 8);
    return `
      <div class="pv-row">
        <div class="pv-score ${scoreCls}" title="Depth ${info.depth}">${scoreStr}</div>
        <div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-bottom:2px;">Line ${idx} • d${info.depth}</div>
          <div class="pv-moves">${sanMoves.join(' ')}</div>
        </div>
      </div>
    `;
  }).join('');
}

function renderSettingsView() {
  headerContext.textContent = 'Settings & Engine Manager';
  viewRoot.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'settings-header';
  header.innerHTML = `
    <div>
      <h2 style="margin:0;">Settings</h2>
      <p class="hint-text" style="margin:4px 0 0;">All preferences are saved automatically in localStorage.</p>
    </div>
    <button id="settings-back" class="btn btn-sm">Back to Menu</button>
  `;
  header.querySelector('#settings-back').addEventListener('click', () => navigateTo('menu'));
  viewRoot.appendChild(header);

  const tabs = document.createElement('div');
  tabs.className = 'settings-tabs';
  const tabDefs = [
    { id: 'general', label: 'Appearance & Input' },
    { id: 'engines', label: 'Engine Manager' },
    { id: 'ai', label: 'Default AI Options' },
  ];
  for (const t of tabDefs) {
    const b = document.createElement('button');
    b.className = `tab-btn${state.settingsTab === t.id ? ' active' : ''}`;
    b.textContent = t.label;
    b.addEventListener('click', () => {
      state.settingsTab = t.id;
      renderSettingsView();
    });
    tabs.appendChild(b);
  }
  viewRoot.appendChild(tabs);

  if (state.settingsTab === 'general') {
    const sec = document.createElement('div');
    sec.className = 'settings-section';
    sec.innerHTML = `
      <h3>Appearance & Input Mode</h3>
      <p class="hint-text">Customize theme and force PC or Mobile interaction layouts for testing on any device.</p>
      <div class="form-grid">
        <div class="form-field">
          <label for="sel-layout-mode">Input & Layout Mode</label>
          <select id="sel-layout-mode">
            <option value="auto" ${state.settings.layoutMode === 'auto' ? 'selected' : ''}>Auto (detect via pointer: coarse &amp; hover: none)</option>
            <option value="pc" ${state.settings.layoutMode === 'pc' ? 'selected' : ''}>PC (drag-and-drop + right-click arrows + board flip in 2P)</option>
            <option value="mobile" ${state.settings.layoutMode === 'mobile' ? 'selected' : ''}>Mobile (tap-only + long-press arrows + piece rotation in 2P)</option>
          </select>
          <span class="hint-text">Currently active mode: <strong>${state.effectiveLayout.toUpperCase()}</strong></span>
        </div>
        <div class="form-field">
          <label for="sel-theme">Color Theme</label>
          <select id="sel-theme">
            <option value="light" ${state.settings.theme === 'light' ? 'selected' : ''}>Light Mode</option>
            <option value="dark" ${state.settings.theme === 'dark' ? 'selected' : ''}>Dark Mode</option>
          </select>
        </div>
      </div>
      <div class="toggle-row" style="margin-top:16px;">
        <div>
          <div style="font-size:0.88rem;font-weight:650;">Sound Effects (Web Audio API)</div>
          <div class="hint-text" style="margin:0;">Synthesized offline move, capture, castling, check, and game-over sounds.</div>
        </div>
        <input id="chk-sound" type="checkbox" ${state.settings.soundEnabled ? 'checked' : ''}>
      </div>
    `;
    sec.querySelector('#sel-layout-mode').addEventListener('change', (e) => {
      state.settings.layoutMode = e.target.value;
      saveSettings(state.settings);
      state.effectiveLayout = applyThemeAndLayout(state.settings);
      renderSettingsView();
    });
    sec.querySelector('#sel-theme').addEventListener('change', (e) => {
      state.settings.theme = e.target.value;
      state.settings.themeUserSet = true;
      saveSettings(state.settings);
      applyThemeAndLayout(state.settings);
      updateChromeButtons();
    });
    sec.querySelector('#chk-sound').addEventListener('change', (e) => {
      state.settings.soundEnabled = e.target.checked;
      saveSettings(state.settings);
      updateChromeButtons();
    });
    viewRoot.appendChild(sec);
  } else if (state.settingsTab === 'engines') {
    if (!engineManagerPanel) {
      engineManagerPanel = new EngineManagerPanel({
        isMobileLayout: () => state.effectiveLayout === 'mobile',
        onEnginesChanged: (list) => {
          state.engines = list;
          if (!state.settings.ai.engineId || !list.some((e) => e.id === state.settings.ai.engineId && e.installed)) {
            state.settings.ai.engineId = getRecommendedEngineId(list, state.effectiveLayout === 'mobile');
            saveSettings(state.settings);
          }
        },
      });
    }
    viewRoot.appendChild(engineManagerPanel.el);
    engineManagerPanel.refresh();
  } else if (state.settingsTab === 'ai') {
    const sec = document.createElement('div');
    sec.className = 'settings-section';
    sec.innerHTML = `
      <h3>Default AI Configuration</h3>
      <p class="hint-text">Applied to new games against AI. You can also adjust these live inside a match via the <strong>Match AI</strong> button.</p>
      <div id="global-ai-form-root"></div>
    `;
    const formRoot = sec.querySelector('#global-ai-form-root');
    const renderForm = () => {
      renderAiSettingsForm({
        container: formRoot,
        aiConfig: state.settings.ai,
        installedEngines: state.engines.filter((e) => e.installed),
        activeCapabilities: state.activeEngineId === state.settings.ai.engineId ? state.engineCapabilities : null,
        isInGame: false,
        onGoToEngineManager: () => {
          state.settingsTab = 'engines';
          renderSettingsView();
        },
        onChange: (key, val, needsRerender) => {
          state.settings.ai[key] = val;
          saveSettings(state.settings);
          if (needsRerender) renderForm();
        },
      });
    };
    renderForm();
    viewRoot.appendChild(sec);
  }
}

/* ==================== GLOBAL EVENT BINDINGS ==================== */

btnHome.addEventListener('click', () => navigateTo('menu'));
btnSettings.addEventListener('click', () => navigateTo('settings'));
btnMatchSettings.addEventListener('click', openInGameAiSettingsModal);

btnTheme.addEventListener('click', () => {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  state.settings.themeUserSet = true;
  saveSettings(state.settings);
  applyThemeAndLayout(state.settings);
  updateChromeButtons();
});

btnSound.addEventListener('click', () => {
  state.settings.soundEnabled = !state.settings.soundEnabled;
  saveSettings(state.settings);
  updateChromeButtons();
});

watchAutoLayoutChange(() => {
  if (state.settings.layoutMode === 'auto') {
    state.effectiveLayout = applyThemeAndLayout(state.settings);
    if (state.route === 'game') {
      syncBoardOrientationAndInteractivity();
    } else if (state.route === 'settings') {
      renderSettingsView();
    } else if (state.route === 'menu') {
      renderMenuView();
    }
  }
});

async function bootstrap() {
  hydrateStaticIcons(document);
  state.effectiveLayout = applyThemeAndLayout(state.settings);
  updateChromeButtons();
  await refreshEngineCatalog();
  renderCurrentView();
}

bootstrap();
