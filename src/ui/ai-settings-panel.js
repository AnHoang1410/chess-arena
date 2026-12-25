/**
 * Shared AI configuration form used in both Global Settings and live In-Game Match Settings.
 * Dynamically adapts controls based on UCI capabilities returned before `uciok`.
 */

import { HASH_OPTIONS } from '../core/settings.js';
import { isCrossOriginIsolated, getDetectedThreads } from '../core/engine-catalog.js';

export function renderAiSettingsForm({
  container,
  aiConfig,
  installedEngines,
  activeCapabilities = null,
  isInGame = false,
  onGoToEngineManager,
  onChange,
}) {
  const advanced = document.createElement('details');
  advanced.open = Boolean(container.querySelector('.advanced-options[open]'));
  advanced.className = 'advanced-options';
  advanced.innerHTML = '<summary>Advanced engine options</summary>';
  const advancedGrid = document.createElement('div');
  advancedGrid.className = 'form-grid';
  advanced.appendChild(advancedGrid);
  container.innerHTML = '';

  const coi = isCrossOriginIsolated();
  const maxCpu = getDetectedThreads();
  const selectedMeta = installedEngines.find((e) => e.id === aiConfig.engineId) || installedEngines[0] || null;

  if (installedEngines.length === 0) {
    const emptyBox = document.createElement('div');
    emptyBox.className = 'alert-box alert-warn';
    emptyBox.innerHTML = `
      <strong>No Chess Engine Installed.</strong> Install Stockfish 19 or Fairy-Stockfish in Engine Manager to play vs AI.
      <div style="margin-top:10px;">
        <button id="btn-jump-em" class="btn btn-sm btn-primary" type="button">Go to Engine Manager</button>
      </div>
    `;
    emptyBox.querySelector('#btn-jump-em')?.addEventListener('click', () => onGoToEngineManager?.());
    container.appendChild(emptyBox);
    return;
  }

  const supportedOpts = activeCapabilities?.options instanceof Map ? activeCapabilities.options : null;
  const isEngineMt = Boolean(
    selectedMeta?.multiThreaded &&
    coi &&
    (!supportedOpts || (supportedOpts.get('Threads')?.max ?? 1) > 1)
  );
  const threadsMax = isEngineMt
    ? Math.min(maxCpu, supportedOpts?.get('Threads')?.max || maxCpu)
    : 1;
  const skillOpt = supportedOpts?.get('Skill Level');
  const eloOpt = supportedOpts?.get('UCI_Elo');
  const hasLimitStrength = !supportedOpts || supportedOpts.has('UCI_LimitStrength');
  const hasSkill = !supportedOpts || supportedOpts.has('Skill Level');
  const hasElo = !supportedOpts || supportedOpts.has('UCI_Elo');

  const eloMin = eloOpt?.min ?? 1320;
  const eloMax = eloOpt?.max ?? 3190;
  const skillMin = skillOpt?.min ?? 0;
  const skillMax = skillOpt?.max ?? 20;
  const currentElo = Math.min(eloMax, Math.max(eloMin, Number(aiConfig.elo) || 1600));
  const currentSkill = Math.min(skillMax, Math.max(skillMin, Number(aiConfig.skillLevel) || 10));

  const grid = document.createElement('div');
  grid.className = 'form-grid';

  // Engine selector
  const engineField = document.createElement('div');
  engineField.className = 'form-field';
  engineField.innerHTML = `
    <label>Active Engine</label>
    <select data-k="engineId">
      ${installedEngines.map((e) => {
        const disabled = e.requiresCOI && !coi ? 'disabled' : '';
        const note = e.requiresCOI && !coi ? ' (Requires COI)' : '';
        return `<option value="${e.id}" ${e.id === (selectedMeta?.id || '') ? 'selected' : ''} ${disabled}>${e.name}${note}</option>`;
      }).join('')}
    </select>
    ${selectedMeta?.supportsVariants ? `<span class="hint-text">Fairy-Stockfish automatically sends <code>UCI_Variant value chess</code> for Traditional Chess.</span>` : ''}
  `;
  grid.appendChild(engineField);

  // Optional NNUE selector for Fairy-Stockfish
  if (selectedMeta?.supportsExternalNnue && selectedMeta.nnueFiles?.length > 0) {
    const nnueField = document.createElement('div');
    nnueField.className = 'form-field';
    nnueField.innerHTML = `
      <label>External NNUE Network (Optional)</label>
      <select data-k="nnueFileName">
        <option value="" ${!aiConfig.nnueFileName ? 'selected' : ''}>None (Built-in Evaluation)</option>
        ${selectedMeta.nnueFiles.map((n) => `<option value="${n.name}" ${aiConfig.nnueFileName === n.name ? 'selected' : ''}>${n.name}</option>`).join('')}
      </select>
    `;
    advancedGrid.appendChild(nnueField);
  }

  // Player Color (for next new game if already in match)
  const colorField = document.createElement('div');
  colorField.className = 'form-field';
  colorField.innerHTML = `
    <label>Player Color ${isInGame ? '(applies on New Game)' : ''}</label>
    <select data-k="playerColor">
      <option value="white" ${aiConfig.playerColor === 'white' ? 'selected' : ''}>White</option>
      <option value="black" ${aiConfig.playerColor === 'black' ? 'selected' : ''}>Black</option>
      <option value="random" ${aiConfig.playerColor === 'random' ? 'selected' : ''}>Random</option>
    </select>
  `;
  grid.appendChild(colorField);

  // Threads
  const threadsField = document.createElement('div');
  threadsField.className = 'form-field';
  const clampedThreads = isEngineMt ? Math.min(threadsMax, Math.max(1, Number(aiConfig.threads) || 1)) : 1;
  threadsField.innerHTML = `
    <label>Threads: <strong>${clampedThreads}</strong> / ${threadsMax}</label>
    <input type="range" data-k="threads" min="1" max="${threadsMax}" step="1" value="${clampedThreads}" ${isEngineMt ? '' : 'disabled'}>
    <span class="hint-text">
      ${isEngineMt
        ? 'Leave one CPU core free for other tasks.'
        : !coi
          ? 'Locked to 1 because crossOriginIsolated (SharedArrayBuffer) is false.'
          : 'Locked to 1 because the selected engine is Single-Threaded.'}
    </span>
  `;
  advancedGrid.appendChild(threadsField);

  // Hash
  const hashField = document.createElement('div');
  hashField.className = 'form-field';
  const hashMaxOpt = supportedOpts?.get('Hash')?.max ?? 1024;
  hashField.innerHTML = `
    <label>Hash Table RAM (MB)</label>
    <select data-k="hash">
      ${HASH_OPTIONS.filter((h) => h <= hashMaxOpt).map((h) => `<option value="${h}" ${Number(aiConfig.hash) === h ? 'selected' : ''}>${h} MB</option>`).join('')}
    </select>
    <span class="hint-text">Default: 32 MB on Mobile, 128 MB on PC.</span>
  `;
  advancedGrid.appendChild(hashField);

  // MultiPV
  const mpvField = document.createElement('div');
  mpvField.className = 'form-field';
  const mpvMax = Math.min(5, supportedOpts?.get('MultiPV')?.max ?? 5);
  const currentMpv = Math.min(mpvMax, Math.max(1, Number(aiConfig.multiPV) || 1));
  mpvField.innerHTML = `
    <label>MultiPV (Principal Variations): <strong>${currentMpv}</strong></label>
    <input type="range" data-k="multiPV" min="1" max="${mpvMax}" step="1" value="${currentMpv}">
    <span class="hint-text" style="color:var(--warn);">Note: Setting MultiPV above 1 may reduce optimal move strength and search speed.</span>
  `;
  advancedGrid.appendChild(mpvField);

  // Search Limit Mode
  const limitModeField = document.createElement('div');
  limitModeField.className = 'form-field';
  limitModeField.innerHTML = `
    <label>Search Limit Mode</label>
    <select data-k="searchLimitMode">
      <option value="movetime" ${aiConfig.searchLimitMode === 'movetime' ? 'selected' : ''}>Move Time (seconds)</option>
      <option value="depth" ${aiConfig.searchLimitMode === 'depth' ? 'selected' : ''}>Search Depth (plies)</option>
    </select>
  `;
  advancedGrid.appendChild(limitModeField);

  // Move Time or Depth value
  const limitValField = document.createElement('div');
  limitValField.className = 'form-field';
  if (aiConfig.searchLimitMode === 'depth') {
    limitValField.innerHTML = `
      <label>Depth: <strong>${aiConfig.depth}</strong></label>
      <input type="range" data-k="depth" min="1" max="24" step="1" value="${aiConfig.depth}">
    `;
  } else {
    limitValField.innerHTML = `
      <label>Move Time (seconds)</label>
      <input type="number" data-k="moveTimeSec" min="0.2" max="30" step="0.1" value="${aiConfig.moveTimeSec}">
    `;
  }
  advancedGrid.appendChild(limitValField);

  // Strength controls
  if (hasSkill) {
    const skillField = document.createElement('div');
    skillField.className = 'form-field';
    skillField.innerHTML = `
      <label>Skill Level: <strong>${currentSkill}</strong> (${skillMin} to ${skillMax})</label>
      <input type="range" data-k="skillLevel" min="${skillMin}" max="${skillMax}" step="1" value="${currentSkill}" ${aiConfig.limitStrength && hasElo ? 'disabled' : ''}>
      <span class="hint-text">${aiConfig.limitStrength ? 'Turn off the Elo limit to adjust skill.' : 'Higher values play stronger.'}</span>
    `;
    grid.appendChild(skillField);
  }

  if (hasLimitStrength && hasElo) {
    const eloField = document.createElement('div');
    eloField.className = 'form-field';
    eloField.innerHTML = `
      <div class="toggle-row">
        <span style="font-size:0.84rem;font-weight:600;">Limit strength by Elo</span>
        <input type="checkbox" aria-label="Limit strength by Elo" data-k="limitStrength" ${aiConfig.limitStrength ? 'checked' : ''}>
      </div>
      <label style="margin-top:4px;">Elo: <strong>${currentElo}</strong> (${eloMin} to ${eloMax})</label>
      <input type="range" data-k="elo" min="${eloMin}" max="${eloMax}" step="10" value="${currentElo}" ${aiConfig.limitStrength ? '' : 'disabled'}>
    `;
    grid.appendChild(eloField);
  }

  container.appendChild(grid);

  const linesToggle = document.createElement('div');
  linesToggle.className = 'toggle-row';
  linesToggle.style.marginTop = '14px';
  linesToggle.innerHTML = `
    <div>
      <div style="font-size:0.86rem;font-weight:650;">Show engine lines</div>
      <div class="hint-text" style="margin:0;">Show suggested moves and scores from White’s perspective.</div>
    </div>
    <input type="checkbox" aria-label="Show engine lines" data-k="showEngineLines" ${aiConfig.showEngineLines ? 'checked' : ''}>
  `;
  container.appendChild(linesToggle);

  if (supportedOpts) {
    const capNote = document.createElement('div');
    capNote.className = 'hint-text';
    capNote.style.marginTop = '10px';
    capNote.textContent = `Active UCI engine: ${activeCapabilities.name} (${supportedOpts.size} options reported before uciok).`;
    advanced.appendChild(capNote);
  }

  container.appendChild(advanced);

  // Bind controls
  container.querySelectorAll('[data-k]').forEach((input) => {
    const key = input.dataset.k;
    input.id = `${container.id}-${key}`;
    const label = input.closest('.toggle-row, .form-field')?.querySelector('label');
    if (label) label.htmlFor = input.id;
    const isRange = input.type === 'range';
    const eventName = input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : isRange ? 'input' : 'change';
    input.addEventListener(eventName, () => {
      let val;
      if (input.type === 'checkbox') val = input.checked;
      else if (['threads', 'hash', 'multiPV', 'skillLevel', 'elo', 'depth', 'moveTimeSec'].includes(key)) {
        val = Number(input.value);
      } else {
        val = input.value;
      }

      if (isRange) {
        const labelStrong = input.closest('.form-field')?.querySelector('label strong');
        if (labelStrong) labelStrong.textContent = String(val);
      }

      const reRenderNeeded = ['engineId', 'limitStrength', 'searchLimitMode'].includes(key);
      onChange?.(key, val, reRenderNeeded);
    });
  });
}
