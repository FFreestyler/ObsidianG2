import type { PageSummary, Progress, VaultPage } from '../../../packages/shared/api.ts';

export type Note = Pick<VaultPage, 'id' | 'title' | 'updatedAt' | 'progress' | 'text'> & {
  revision?: string;
  tasks: Pick<VaultPage['tasks'][number], 'checked' | 'text'>[];
};
export interface Source {
  pages(signal: AbortSignal): Promise<PageSummary[]>;
  page(id: string, signal: AbortSignal): Promise<Note>;
  setTask?(note: Note, index: number, checked: boolean, signal: AbortSignal): Promise<Note>;
  createNote?(folder: string, text: string, key: string, signal: AbortSignal): Promise<PageSummary>;
}
export type Shortcut = 'today' | 'week';

export interface Preferences {
  folders: string[];
  today: string;
  week: string;
  widget: string;
  interval: number;
  language: string;
  destination: string;
  favorites: string[];
}

export function folderOf(page: PageSummary) {
  const separator = page.relativePath.lastIndexOf('/');
  return separator < 0 ? '/' : page.relativePath.slice(0, separator);
}

export const folderLabel = (folder: string) => folder === '/' ? 'Корень Vault' : folder;

export function folderNames(pages: PageSummary[]) {
  return [...new Set(pages.map(folderOf))].sort((a, b) => a.localeCompare(b, 'ru'));
}

export function parsePreferences(raw: string, pages: PageSummary[], demo: boolean, optInFolders = false): Preferences {
  const available = folderNames(pages);
  const defaults: Preferences = {
    folders: optInFolders ? [] : available, today: '', week: '', widget: 'today', interval: 1,
    language: 'ru', destination: available.includes('Inbox') ? 'Inbox' : available[0] ?? '',
    favorites: demo ? ['december', 'work'] : [],
  };
  if (!raw) return defaults;
  try {
    const saved: Preferences = JSON.parse(raw);
    if (!Array.isArray(saved.folders) || !Array.isArray(saved.favorites) ||
      ![saved.today, saved.week, saved.widget, saved.language, saved.destination].every(
        (value) => typeof value === 'string')) return defaults;
    return {
      folders: available.filter((folder) => saved.folders.includes(folder)),
      today: saved.today, week: saved.week, widget: saved.widget,
      interval: [1, 5, 15].includes(saved.interval) ? saved.interval : defaults.interval,
      language: saved.language === 'en' ? 'en' : 'ru',
      destination: available.includes(saved.destination) ? saved.destination : defaults.destination,
      favorites: saved.favorites.filter((id) => typeof id === 'string'),
    };
  } catch {
    return defaults;
  }
}

export function visiblePages(pages: PageSummary[], settings: Preferences) {
  const folders = new Set(settings.folders);
  const favorites = new Set(settings.favorites);
  return pages.filter((page) => folders.has(folderOf(page))).sort((a, b) =>
    Number(favorites.has(b.id)) - Number(favorites.has(a.id)));
}

export function localDate(date: Date) {
  const twoDigits = (n: number) => String(n).padStart(2, '0');
  return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('-');
}

export function resolvePage(source: string, pages: PageSummary[], settings: Preferences, date = new Date()) {
  if (source !== 'today' && source !== 'week') return pages.find((page) => page.id === source);
  const override = settings[source];
  if (override) return pages.find((page) => page.id === override);
  const path = source === 'today' ? `Daily Notes/${localDate(date)}.md` : 'Plans/Неделя.md';
  return pages.find((page) => page.relativePath === path);
}

export const shortcutLabels = { today: 'Сегодня', week: 'На неделю' };
export function widgetTitle(source: string, page: PageSummary) {
  return source === 'today' || source === 'week' ? shortcutLabels[source] : page.title;
}

export function progressLabel(progress?: Progress) {
  return progress?.total ? `${progress.completed}/${progress.total}` : '';
}

export function duplicateTitles(pages: PageSummary[]) {
  const visited = new Set<string>();
  const duplicates = new Set<string>();
  for (const {title} of pages) {
    if (visited.has(title)) duplicates.add(title);
    visited.add(title);
  }
  return duplicates;
}

export function counted(count: number, forms: [string, string, string]) {
  const rule = new Intl.PluralRules('ru').select(count);
  return count + ' ' + forms[rule === 'one' ? 0 : rule === 'few' ? 1 : 2];
}

export function noteText(note: Note) {
  const lines = note.text.split('\n');
  if (lines[0]?.trim() === note.title.trim() && lines.length > 1) lines.shift();
  return lines.join('\n').trim();
}
