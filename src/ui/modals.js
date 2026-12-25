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

// Native modal focus handling keeps keyboard input inside the current dialog.
export function mountDialog(content, onDismiss, dismissible = true) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-backdrop';
  dialog.setAttribute('aria-label', content.querySelector('h3').textContent);
  dialog.appendChild(content);
  document.getElementById('modal-root').appendChild(dialog);
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  const dismiss = () => {
    if (!dismissible) return;
    close();
    onDismiss?.();
  };
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dismiss();
  });
  dialog.showModal();
  return close;
}

export function showModal({ title, bodyHtml = '', wide = false, rotated180 = false, closeOnBackdrop = true, actions = [] }) {
  return new Promise((resolve) => {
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
      unmount();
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

    const unmount = mountDialog(dialog, () => resolve(null), closeOnBackdrop);
  });
}

export function showPromotionModal(adapter, color, rotated180 = false) {
  const pieces = [
    { type: 'q', label: 'Queen' },
    { type: 'r', label: 'Rook' },
    { type: 'b', label: 'Bishop' },
    { type: 'n', label: 'Knight' },
  ];

  return new Promise((resolve) => {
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
      unmount();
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

    const unmount = mountDialog(dialog, () => resolve(null));
  });
}
