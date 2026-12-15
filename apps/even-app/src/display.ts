import type { Display, DisplayInput, Screen } from './navigation.ts';

export function node(tag: string, className: string, text = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function header(title: string, meta: string, crystal = false) {
  const bar = node('header', 'glass-header');
  if (crystal) bar.append(node('i', 'gem'));
  bar.append(node('strong', 'glass-title', title), node('span', 'glass-meta', meta));
  return bar;
}

function renderRows(screen: Screen, input: (event: DisplayInput) => void) {
  const rows = node('div', 'rows');
  screen.items?.forEach((item, index) => {
    const row = node('div', 'row');
    const selected = screen.selected === index;
    if (selected) row.classList.add('selected');
    if (item.favorite !== undefined) {
      const star = document.createElement('button');
      star.className = 'favorite';
      star.setAttribute('aria-label', (item.favorite ? 'Убрать из избранного' : 'В избранное') + ' — ' + item.label);
      star.setAttribute('aria-pressed', String(item.favorite));
      star.textContent = item.favorite ? '★' : '□';
      star.onclick = () => input({ type: 'favorite', index });
      row.append(star);
    }
    const button = document.createElement('button');
    button.className = 'row-open';
    button.setAttribute('aria-label', item.label);
    button.setAttribute('aria-current', String(selected));
    button.onclick = () => input({ type: 'select', index });
    button.append(node('span', 'row-name', item.label), node('span', 'row-meta', item.detail));
    row.append(button);
    rows.append(row);
  });
  const position = screen.position;
  if (position && position.total > 4) {
    const track = node('div', 'track');
    const thumb = node('span', '');
    thumb.style.height = 400 / position.total + '%';
    thumb.style.top = (position.index / (position.total - 1)) * (100 - 400 / position.total) + '%';
    track.append(thumb);
    rows.append(track);
  }
  return rows;
}

export function browserDisplay(input: (event: DisplayInput) => void, exit: () => void): Display {
  const glass = document.querySelector<HTMLElement>('#preview')!;
  const dialog = document.querySelector<HTMLDialogElement>('#exit-dialog')!;
  const controls = document.querySelector<HTMLElement>('#controls')!;
  const buttons = controls.querySelectorAll<HTMLButtonElement>('button');
  const menuButton = document.querySelector<HTMLButtonElement>('#glass-menu')!;
  const menu = document.getElementById('side-menu')!;
  const dictate = document.getElementById('dictate')!;
  let touchStart: number | undefined;
  let suppressClickUntil = 0;
  const events = new AbortController();
  const options = { signal: events.signal };

  let tap: ReturnType<typeof setTimeout> | undefined;
  function toggleMenu(open: boolean) {
    clearTimeout(tap);
    menu.hidden = !open;
    menuButton.setAttribute('aria-expanded', String(open));
    if (open) dictate.focus({ preventScroll: true });
  }
  menuButton.addEventListener('click', () => toggleMenu(menu.hidden), options);
  dictate.addEventListener('click', () => {
    toggleMenu(false);
    input({ type: 'dictate' });
  }, options);
  document.addEventListener('click', (event) => {
    if (menu.hidden || !(event.target instanceof Node) ||
      menu.contains(event.target) || menuButton.contains(event.target)) return;
    toggleMenu(false);
    // Dismissing the overlay must not also mark a task underneath.
    if (glass.contains(event.target) || controls.contains(event.target)) {
      event.stopPropagation();
      event.preventDefault();
    }
  }, { ...options, capture: true });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      toggleMenu(false);
      menuButton.focus();
    }
  }, options);
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'exit') exit();
    else glass.focus({ preventScroll: true });
  }, options);

  // Wait for a possible second tap before opening a page or changing a task.
  function singleTap(event: DisplayInput) {
    clearTimeout(tap);
    tap = setTimeout(() => input(event), 300);
  }

  function press(type: DisplayInput['type']) {
    clearTimeout(tap);
    input({ type });
    glass.focus({ preventScroll: true });
  }
  for (const button of buttons) {
    const type = button.dataset.input as DisplayInput['type'];
    if (type === 'select') {
      button.addEventListener('click', () => singleTap({ type }), options);
      button.addEventListener('dblclick', () => press('back'), options);
    } else button.addEventListener('click', () => press(type), options);
  }
  glass.addEventListener('dblclick', (event) => {
    event.preventDefault();
    press('back');
  }, options);
  glass.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return;
    const keys: Record<string, DisplayInput['type']> = {
      ArrowUp: 'previous', ArrowDown: 'next', Escape: 'back', Enter: 'select',
    };
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      press(keys[event.key]);
    }
  }, options);
  glass.addEventListener('touchstart', (event) => {
    touchStart = event.touches[0]?.clientY;
  }, options);
  glass.addEventListener('touchend', (event) => {
    if (touchStart === undefined) return;
    const distance = event.changedTouches[0].clientY - touchStart;
    touchStart = undefined;
    if (Math.abs(distance) < 30) return;
    suppressClickUntil = Date.now() + 350;
    press(distance > 0 ? 'next' : 'previous');
  }, options);
  glass.addEventListener('click', (event) => {
    if (Date.now() < suppressClickUntil) {
      event.stopPropagation();
      event.preventDefault();
    }
  }, { ...options, capture: true });

  return {
    show(screen) {
      menuButton.hidden = !screen.canDictate;
      if (!menu.hidden) toggleMenu(false);
      const hasFocus = glass.contains(document.activeElement);
      if (glass.dataset.mode !== screen.mode) clearTimeout(tap);
      const top = header(screen.title, screen.meta ?? '');
      const body = node('div', 'glass-body');
      const footer = node('footer', 'glass-footer', screen.hint);
      glass.dataset.mode = screen.mode;
      if (screen.items) {
        body.append(renderRows(screen, singleTap));
      } else {
        const text = node('p', 'reading', screen.body);
        body.append(text);
        if (screen.mode === 'reader') {
          if (screen.lead && screen.body) {
            text.replaceChildren(node('strong', '', screen.lead), screen.body.slice(screen.lead.length).trimStart());
          }
          footer.append(node('span', '', 'Двойное — назад'));
          body.onclick = () => singleTap({ type: 'next' });
        }
      }
      glass.replaceChildren(top, body, footer);
      if (hasFocus) glass.focus({ preventScroll: true });
      const position = screen.position;
      for (const button of buttons) {
        const action = button.dataset.input;
        if (action === 'back') button.textContent = screen.mode === 'list' ? 'Выход' : 'Назад';
        if (action === 'select') button.disabled = !screen.items &&
          !(screen.mode === 'reader' && position && position.index < position.total - 1);
        if (action === 'next' || action === 'previous') {
          const index = position?.index ?? screen.selected ?? 0;
          const total = position?.total ?? screen.items?.length ?? 0;
          button.disabled = action === 'next' ? index >= total - 1 : index <= 0;
        }
      }
    },
    close() {
      if (dialog.open) return;
      dialog.returnValue = 'stay';
      dialog.showModal();
    },
    dispose() { clearTimeout(tap); events.abort(); },
  };
}
