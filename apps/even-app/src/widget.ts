import { header, node } from './display.ts';
import { counted, noteText, progressLabel, resolvePage, widgetTitle, type Note, type Preferences, type Source } from './model.ts';
import type { PageSummary } from '../../../packages/shared/api.ts';
import { messageOf } from './navigation.ts';

function progressBar(percent: number) {
  const meter = node('div', 'meter');
  const fill = node('div', '');
  fill.style.width = percent + '%';
  meter.append(fill);
  return meter;
}

function renderTaskWidget(note: Note, expanded: boolean) {
  const { completed, total } = note.progress;
  const percent = Math.round(completed / total * 100);
  const remaining = total - completed;
  const summary = node('div', 'summary');
  const count = node('div', 'ratio');
  const tasks = node('div', 'tasks');
  if (expanded) {
    count.append(node('strong', '', percent + '%'));
    summary.append(count, progressBar(percent),
      node('div', '', `${completed} из ${total} выполнено`), node('div', 'secondary', 'Осталось ' + remaining));
  } else {
    count.append(node('strong', '', progressLabel(note.progress)), node('span', '', percent + '%'));
    summary.append(count, progressBar(percent));
  }
  const pending = note.tasks.filter((task) => !task.checked);
  const items = expanded ? pending.concat(note.tasks.filter((task) => task.checked)) : pending;
  tasks.append(node('div', 'secondary', expanded ? 'ЗАДАЧИ' : 'Следующие задачи'));
  if (!remaining) tasks.append(node('div', 'complete', 'Все задачи выполнены'));
  const limit = expanded ? (remaining ? 4 : 3) : 2;
  for (const task of items.slice(0, limit)) {
    tasks.append(node('div', task.checked ? 'task done' : 'task', (task.checked ? '✓ ' : '□ ') + task.text));
  }
  const content = node('div', 'task-widget');
  content.append(summary, tasks);
  const more = remaining > limit ? 'Ещё ' + counted(remaining - limit, ['задача', 'задачи', 'задач']) : '';
  return { content, more };
}

function renderWidget(glass: HTMLElement, note: Note, title: string, fetched: Date, expanded: boolean) {
  const date = fetched.toLocaleDateString('ru-RU', { day: 'numeric', month: expanded ? 'long' : 'short' });
  const time = fetched.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const top = header(expanded ? 'Obsidian / ' + title : 'Obsidian', date, !expanded);
  const body = node('div', 'widget-body');
  const footer = node('footer', 'glass-footer');
  if (!expanded) body.append(node('h3', '', title));
  if (note.progress.total) {
    const { content, more } = renderTaskWidget(note, expanded);
    body.append(content);
    const heading = note.text.split('\n')[0];
    const label = expanded && !more && !/^\[[ x]\]/u.test(heading) ? heading : more;
    footer.append(node('span', '', label));
  } else {
    const modified = note.updatedAt && new Date(note.updatedAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    body.append(node('p', 'secondary', 'Последняя запись'),
      node('p', 'excerpt', noteText(note).replace(/\s+/gu, ' ') || 'Заметка пуста'));
    footer.append(node('span', '', modified ? 'Изменено ' + modified : ''));
  }
  footer.append(node('span', '', (expanded ? 'Обновлено ' : '↻ ') + time));
  glass.replaceChildren(top, body, footer);
}

export function widgetPreview(onFailure: (error: unknown) => void) {
  const glass = document.querySelector<HTMLElement>('#dashboard')!;
  const sizes = document.querySelectorAll<HTMLButtonElement>('#sizes button');
  let expanded = false;
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: { note: Note; title: string; fetched: Date } | undefined;

  function redraw() {
    glass.parentElement!.classList.toggle('compact', !expanded);
    for (const button of sizes) button.setAttribute('aria-pressed', String((button.dataset.size === 'expanded') === expanded));
    if (snapshot) renderWidget(glass, snapshot.note, snapshot.title, snapshot.fetched, expanded);
  }
  for (const button of sizes) {
    button.onclick = () => {
      expanded = button.dataset.size === 'expanded';
      redraw();
    };
  }
  redraw();

  function clear() {
    clearTimeout(timer);
    request?.abort();
    snapshot = undefined;
    glass.replaceChildren();
  }

  function show(source: Source, pages: PageSummary[], settings: Preferences) {
    clear();
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;

    async function refresh() {
      const page = resolvePage(settings.widget, pages, settings);
      if (!page) {
        glass.replaceChildren(node('p', 'widget-message', 'Выберите доступную страницу в настройках Dashboard.'));
        return;
      }
      try {
        const note = await source.page(page.id, signal);
        if (signal.aborted) return;
        snapshot = { note, title: widgetTitle(settings.widget, page), fetched: new Date() };
        redraw();
      } catch (error) {
        if (signal.aborted) return;
        snapshot = undefined;
        glass.replaceChildren(node('p', 'widget-message', messageOf(error)));
        onFailure(error);
      }
      if (!signal.aborted) timer = setTimeout(refresh, settings.interval * 60_000);
    }
    glass.replaceChildren(node('p', 'widget-message', 'Загрузка…'));
    void refresh();
  }
  return { show, clear };
}
