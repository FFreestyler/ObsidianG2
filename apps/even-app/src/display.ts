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

function sampleWave() {
  const wave = node('div', 'wave');
  wave.setAttribute('aria-hidden', 'true');
  for (const height of [9, 15, 23, 12, 31, 40, 17, 28, 48, 23, 35, 57, 32, 45, 16, 25, 38, 19, 31, 42, 18, 9, 23, 13, 8]) {
    const bar = node('i', '');
    bar.style.height = height + '%';
    bar.style.opacity = String(0.35 + height / 80);
    wave.append(bar);
  }
  return wave;
}

export function browserDisplay(input: (event: DisplayInput) => void): Display {
  const glass = document.querySelector<HTMLElement>('#preview')!;
  const controls = document.querySelector<HTMLElement>('#controls')!;
  const buttons = controls.querySelectorAll<HTMLButtonElement>('button');
  let touchStart: number | undefined;
  let suppressClickUntil = 0;
  const events = new AbortController();
  const options = { signal: events.signal };

  function press(type: DisplayInput['type']) {
    input({ type });
    glass.focus({ preventScroll: true });
  }
  for (const button of buttons) {
    button.addEventListener('click', () => press(button.dataset.input as DisplayInput['type']), options);
  }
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
      const hasFocus = glass.contains(document.activeElement);
      const top = header(screen.title, screen.meta ?? '', screen.mode === 'home');
      const body = node('div', 'glass-body');
      const footer = node('footer', 'glass-footer', screen.hint);
      glass.dataset.mode = screen.mode;
      if (screen.items) {
        body.append(renderRows(screen, input));
      } else {
        if (screen.mode === 'voice') body.append(sampleWave());
        const text = node('p', 'reading', screen.body);
        body.append(text);
        if (screen.mode === 'reader') {
          if (screen.lead && screen.body) {
            text.replaceChildren(node('strong', '', screen.lead), screen.body.slice(screen.lead.length).trimStart());
          }
          footer.append(node('span', '', 'Двойное — назад'));
          body.onclick = () => press('next');
        }
        if (screen.mode === 'voice') body.onclick = () => press('back');
      }
      glass.replaceChildren(top, body, footer);
      if (hasFocus) glass.focus({ preventScroll: true });
      const position = screen.position;
      for (const button of buttons) {
        const action = button.dataset.input;
        if (action === 'back') button.disabled = !screen.canBack;
        if (action === 'select') button.disabled = !screen.items && screen.mode !== 'voice' &&
          !(screen.mode === 'reader' && position && position.index < position.total - 1);
        if (action === 'next' || action === 'previous') {
          const index = position?.index ?? screen.selected ?? 0;
          const total = position?.total ?? screen.items?.length ?? 0;
          button.disabled = action === 'next' ? index >= total - 1 : index <= 0;
        }
      }
    },
    close() { document.querySelector<HTMLElement>('#phone')?.scrollIntoView({ behavior: 'smooth' }); },
    dispose() { events.abort(); },
  };
}
