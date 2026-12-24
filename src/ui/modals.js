/**
 * Shared modal helpers: Promotion dialog (rotatable for Mobile Local 2P),
 * In-Game dialogs, and Toast notifications.
 */

export function showToast(message, type = 'info', durationMs = 3600) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, durationMs);
}

export function showModal({ title, bodyHtml = '', wide = false, rotated180 = false, closeOnBackdrop = true, actions = [] }) {
  const root = document.getElementById('modal-root');
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const dialog = document.createElement('div');
    dialog.className = `modal-dialog${wide ? ' wide' : ''}${rotated180 ? ' rotated-180' : ''}`;

    const h = document.createElement('h3');
    h.style.margin = '0 0 8px';
    h.textContent = title;
    dialog.appendChild(h);

    const bodyWrap = document.createElement('div');
    if (typeof bodyHtml === 'string') bodyWrap.innerHTML = bodyHtml;
    else if (bodyHtml instanceof Node) bodyWrap.appendChild(bodyHtml);
    dialog.appendChild(bodyWrap);

    const close = (value = null) => {
      backdrop.remove();
      resolve(value);
    };

    if (actions.length > 0) {
      const actionBar = document.createElement('div');
      actionBar.className = 'modal-actions';
      for (const act of actions) {
        const btn = document.createElement('button');
        btn.className = `btn ${act.className || ''}`;
        btn.textContent = act.label;
        btn.addEventListener('click', () => close(act.value));
        actionBar.appendChild(btn);
      }
      dialog.appendChild(actionBar);
    }

    if (closeOnBackdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) close(null);
      });
    }

    backdrop.appendChild(dialog);
    root.appendChild(backdrop);
  });
}

export function showPromotionModal(adapter, color, rotated180 = false) {
  const root = document.getElementById('modal-root');
  const pieces = [
    { type: 'q', label: 'Queen' },
    { type: 'r', label: 'Rook' },
    { type: 'b', label: 'Bishop' },
    { type: 'n', label: 'Knight' },
  ];

  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const dialog = document.createElement('div');
    dialog.className = `modal-dialog${rotated180 ? ' rotated-180' : ''}`;

    const title = document.createElement('h3');
    title.style.margin = '0';
    title.textContent = 'Promote Pawn';
    dialog.appendChild(title);

    const sub = document.createElement('p');
    sub.className = 'hint-text';
    sub.textContent = 'Choose the piece to promote your pawn into.';
    dialog.appendChild(sub);

    const grid = document.createElement('div');
    grid.className = 'promo-grid';

    const finish = (choice) => {
      backdrop.remove();
      resolve(choice);
    };

    for (const p of pieces) {
      const btn = document.createElement('button');
      btn.className = 'promo-btn';
      btn.innerHTML = `${adapter.getPieceSvg(color, p.type)}<span style="font-size:0.82rem;font-weight:700;">${p.label}</span>`;
      btn.addEventListener('click', () => finish(p.type));
      grid.appendChild(btn);
    }
    dialog.appendChild(grid);

    const cancelRow = document.createElement('div');
    cancelRow.className = 'modal-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn-sm';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => finish(null));
    cancelRow.appendChild(cancelBtn);
    dialog.appendChild(cancelRow);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });

    backdrop.appendChild(dialog);
    root.appendChild(backdrop);
  });
}
