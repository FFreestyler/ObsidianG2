import type { PageSummary, Progress } from '../../../packages/shared/api.ts';
import { fitLabel, paginateReader } from './reader.ts';
import {
  duplicateTitles, folderOf, noteText, progressLabel, resolvePage, shortcutLabels, visiblePages,
  type Note, type Preferences, type Source,
} from './model.ts';
import { VaultRequestError } from './vault-client.ts';

export interface Item {
  label: string;
  detail?: string;
  favorite?: boolean;
}

export interface Screen {
  mode: 'home' | 'list' | 'tasks' | 'reader' | 'voice' | 'status';
  title: string;
  meta?: string;
  hint: string;
  body?: string;
  lead?: string;
  items?: Item[];
  selected?: number;
  position?: { index: number; total: number };
  canBack?: boolean;
  canFavorite?: boolean;
}

export type DisplayInput = { type: 'select' | 'favorite'; index?: number } |
  { type: 'back' | 'previous' | 'next' };
export interface Display {
  show(screen: Screen): void;
  close(): void;
  dispose(): void;
}

export function setupScreen(message = 'Подключите GitHub или Vault Bridge в приложении.'): Screen {
  return { mode: 'status', title: 'Obsidian', body: message, hint: '' };
}

export function messageOf(error: unknown) {
  return error instanceof VaultRequestError ? error.message : 'Не удалось прочитать Vault.';
}

const rowsPerScreen = 4;
const shortcuts = ['today', 'week'] as const;

interface NavigationHooks {
  changed?: () => void;
  compose?: () => void;
  writing?: (active: boolean) => void;
}

export class Navigation {
  private screen = setupScreen();
  private pages: PageSummary[] = [];
  private duplicates = new Set<string>();
  private homeIndex = 0;
  private listIndex = 0;
  private taskIndex = 0;
  private writing = false;
  private inList = false;
  private progress = new Map<string, Progress>();
  private pending = new Map<string, AbortController>();
  private request?: AbortController;
  private parts: string[] = [];
  private current?: Note;
  private offline = false;
  private display: Display;
  private source: Source;
  private demo: boolean;
  private settings: Preferences;
  private error: (error: unknown) => void;
  private saveFavorite: (id: string) => void;
  private hooks: NavigationHooks;

  constructor(display: Display, source: Source, demo: boolean, settings: Preferences,
    error: (error: unknown) => void, saveFavorite: (id: string) => void,
    hooks: NavigationHooks = {}) {
    this.display = display;
    this.source = source;
    this.demo = demo;
    this.settings = settings;
    this.error = error;
    this.saveFavorite = saveFavorite;
    this.hooks = hooks;
  }

  update(pages: PageSummary[], settings: Preferences, keepSelection = false) {
    const selected = this.pages[this.listIndex]?.id;
    this.settings = settings;
    this.pages = visiblePages(pages, settings);
    this.duplicates = duplicateTitles(this.pages);
    if (!keepSelection) {
      this.cancel();
      this.progress.clear();
      this.inList = false;
      this.offline = false;
      this.homeIndex = 0;
      this.listIndex = 0;
    } else {
      this.listIndex = Math.max(0, this.pages.findIndex((page) => page.id === selected));
      if (!this.screen.items || this.screen.mode === 'tasks') return;
    }
    this.menu();
  }

  cancel() {
    this.request?.abort();
    if (this.writing) this.hooks.writing?.(false);
    this.writing = false;
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
    this.current = undefined;
    this.parts = [];
  }

  private show(screen: Screen) {
    this.screen = screen;
    this.display.show(screen);
  }

  private shortcut(index: number) {
    return resolvePage(shortcuts[index], this.pages, this.settings);
  }

  private menu() {
    if (this.inList) {
      if (!this.pages.length) {
        this.show({ mode: 'status', title: 'Мои страницы', body: 'В доступных папках нет заметок.',
          canBack: true, hint: 'Двойное — назад' });
        return;
      }
      const offset = this.listOffset();
      const slice = this.pages.slice(offset, offset + rowsPerScreen);
      const items = slice.map((page) => {
        const duplicate = this.duplicates.has(page.title);
        return {
          label: duplicate ? fitLabel(page.title, 180) + ' · ' + fitLabel(folderOf(page), 154) : fitLabel(page.title, 371),
          detail: progressLabel(this.progress.get(page.id)), favorite: this.settings.favorites.includes(page.id),
        };
      });
      this.show({ mode: 'list', title: 'Мои страницы', items, selected: this.listIndex - offset, canBack: true,
        meta: `${this.listIndex + 1} / ${this.pages.length}`, position: { index: this.listIndex, total: this.pages.length },
        canFavorite: true, hint: 'Нажатие — открыть · Двойное — назад' });
      this.loadProgress(slice);
      return;
    }

    const shortcutsPages = shortcuts.map((_, index) => this.shortcut(index));
    const items: Item[] = shortcuts.map((name, index) => ({
      label: shortcutLabels[name],
      detail: shortcutsPages[index] ? progressLabel(this.progress.get(shortcutsPages[index].id)) : '—',
    }));
    items.push({ label: 'Мои страницы', detail: '›' }, { label: '+ Голосовая заметка' });
    this.show({ mode: 'home', title: 'Obsidian', selected: this.homeIndex, items,
      meta: this.offline ? 'Нет связи' : this.demo ? 'Демо' : 'Подключено',
      hint: 'Свайп — выбор · Нажатие — открыть' });
    this.loadProgress(shortcutsPages.filter((page) => page !== undefined));
  }

  private loadProgress(visible: PageSummary[]) {
    const ids = new Set(visible.map((page) => page.id));
    for (const [id, request] of this.pending) {
      if (!ids.has(id)) {
        request.abort();
        this.pending.delete(id);
      }
    }
    for (const id of ids) {
      if (this.pending.has(id) || this.progress.has(id) || this.offline) continue;
      const request = new AbortController();
      this.pending.set(id, request);
      void this.source.page(id, request.signal).then((note) => {
        if (request.signal.aborted) return;
        this.progress.set(id, note.progress);
        if (this.screen.items) this.menu();
      }).catch((error) => {
        if (request.signal.aborted) return;
        if (error instanceof VaultRequestError && error.status === 404) {
          // A note may have been moved since the catalog was loaded.
          this.progress.set(id, { completed: 0, total: 0 });
          return;
        }
        this.offline = true;
        if (this.screen.mode === 'home') this.menu();
        this.error(error);
      }).finally(() => {
        if (this.pending.get(id) === request) this.pending.delete(id);
      });
    }
  }

  private listOffset() {
    return Math.max(0, Math.min(this.listIndex - rowsPerScreen + 1, this.pages.length - rowsPerScreen));
  }

  private taskOffset() {
    return Math.max(0, this.taskIndex - rowsPerScreen + 1);
  }

  private tasks(note: Note) {
    const offset = this.taskOffset();
    const items: Item[] = note.tasks.slice(offset, offset + rowsPerScreen).map((task) => ({
      label: (task.checked ? '[x] ' : '[ ] ') + fitLabel(task.text.replace(/\s+/gu, ' '), 407),
    }));
    if (items.length < rowsPerScreen) items.push({ label: 'Читать заметку', detail: '›' });
    this.show({ mode: 'tasks', title: fitLabel(note.title, 370), meta: progressLabel(note.progress),
      items, selected: this.taskIndex - offset, canFavorite: true, canBack: true,
      position: { index: this.taskIndex, total: note.tasks.length + 1 },
      hint: this.writing ? 'Сохранение в GitHub…' : this.taskIndex === note.tasks.length
        ? 'Нажатие — открыть · Двойное — назад' : 'Нажатие — отметить · Двойное — назад' });
  }

  private async selectTask(index: number) {
    const note = this.current;
    if (!note || !this.source.setTask || index < 0 || index > note.tasks.length) return;
    this.taskIndex = index;
    if (index === note.tasks.length) return this.reader(0);
    const request = new AbortController();
    this.request = request;
    this.writing = true;
    this.hooks.writing?.(true);
    this.tasks(note);
    try {
      const result = await this.source.setTask(note, index, !note.tasks[index].checked, request.signal);
      if (request.signal.aborted) return;
      this.writing = false;
      this.hooks.writing?.(false);
      this.progress.set(result.id, result.progress);
      this.setCurrent(result);
      this.tasks(result);
      this.hooks.changed?.();
    } catch (error) {
      if (request.signal.aborted) return;
      this.writing = false;
      this.hooks.writing?.(false);
      this.progress.delete(note.id);
      this.show({ mode: 'status', title: 'Проверьте задачу', body: messageOf(error),
        hint: 'Двойное — назад', canBack: true });
      this.error(error);
    }
  }

  private setCurrent(note: Note) {
    this.current = note;
    const fullTitle = fitLabel(note.title, 375) === note.title ? '' : note.title + '\n\n';
    this.parts = paginateReader(fullTitle + noteText(note));
  }

  private reader(index: number) {
    if (!this.current) return;
    const text = this.parts[index];
    const lead = index === 0 && text.includes('\n\n') ? text.split('\n\n')[0] : '';
    this.show({ mode: 'reader', title: fitLabel(this.current.title, 375),
      body: text, meta: `${index + 1} / ${this.parts.length}`,
      lead: lead.length <= 38 && !lead.includes('\n') ? lead : undefined,
      position: { index, total: this.parts.length }, canBack: true, canFavorite: true,
      hint: this.parts.length > 1 ? '▲ ▼ Листать' : '' });
  }

  private async open(page?: PageSummary) {
    this.cancel();
    const title = page ? fitLabel(page.title, 500) : shortcutLabels[shortcuts[this.homeIndex]];
    const status: Screen = { mode: 'status', title, canBack: true, hint: 'Двойное — назад' };
    if (!page) {
      this.show({ ...status, body: 'Страница не найдена. Выберите её в настройках быстрого доступа на телефоне.' });
      return;
    }
    this.show({ ...status, body: 'Загрузка…' });
    const request = new AbortController();
    this.request = request;
    try {
      const note = await this.source.page(page.id, request.signal);
      if (request.signal.aborted) return;
      this.offline = false;
      this.setCurrent(note);
      this.progress.set(note.id, note.progress);
      this.taskIndex = 0;
      if (note.tasks.length && this.source.setTask) this.tasks(note);
      else this.reader(0);
    } catch (error) {
      if (request.signal.aborted) return;
      this.offline = !(error instanceof VaultRequestError && error.status === 404);
      this.show({ ...status, body: messageOf(error) });
      this.error(error);
    }
  }

  handle(input: DisplayInput): void {
    if (this.writing) return;
    const { mode, position } = this.screen;
    if (input.type === 'back') {
      if (mode === 'home') return this.display.close();
      if (mode === 'reader' && this.source.setTask && this.current?.tasks.length) return this.tasks(this.current);
      if (mode === 'list' || (!this.pages.length && this.inList)) this.inList = false;
      this.cancel();
      this.menu();
      return;
    }
    if (input.type === 'previous' || input.type === 'next') {
      const step = input.type === 'previous' ? -1 : 1;
      if (mode === 'reader' && position) {
        const next = position.index + step;
        if (next >= 0 && next < position.total) this.reader(next);
      } else if (mode === 'tasks' && this.current) {
        this.taskIndex = Math.max(0, Math.min(this.current.tasks.length, this.taskIndex + step));
        this.tasks(this.current);
      } else if (this.screen.items) {
        if (mode === 'home') this.homeIndex = Math.max(0, Math.min(3, this.homeIndex + step));
        else this.listIndex = Math.max(0, Math.min(this.pages.length - 1, this.listIndex + step));
        this.menu();
      }
      return;
    }
    if (input.type === 'favorite') {
      const index = input.index === undefined ? this.listIndex : this.listOffset() + input.index;
      const id = mode === 'reader' || mode === 'tasks' ? this.current?.id : mode === 'list' ? this.pages[index]?.id : undefined;
      if (id) this.saveFavorite(id);
      return;
    }
    if (input.type !== 'select') return;
    if (mode === 'reader') return this.handle({ type: 'next' });
    if (mode === 'voice') return this.handle({ type: 'back' });
    if (!this.screen.items) return;
    const index = input.index ?? this.screen.selected ?? 0;
    if (!this.screen.items[index]) return;
    if (mode === 'tasks') {
      void this.selectTask(this.taskOffset() + index);
      return;
    }
    if (mode === 'list') {
      this.listIndex = this.listOffset() + index;
      void this.open(this.pages[this.listIndex]);
      return;
    }
    this.homeIndex = index;
    if (index < 2) {
      void this.open(this.shortcut(index));
    } else if (index === 2) {
      this.inList = true;
      this.menu();
    } else {
      this.cancel();
      if (this.hooks.compose) {
        if (!this.source.createNote) {
          this.show({ mode: 'status', title: 'Только чтение', canBack: true, hint: 'Двойное — назад',
            body: 'Для новых заметок разрешите запись при подключении GitHub на телефоне.' });
          return;
        }
        if (!this.settings.folders.includes(this.settings.destination)) {
          this.show({ mode: 'status', title: 'Новая заметка', canBack: true, hint: 'Двойное — назад',
            body: 'Выберите папку для заметок на телефоне и сохраните настройки.' });
          return;
        }
        this.show({ mode: 'status', title: 'Новая заметка', canBack: true, hint: 'Двойное — назад',
          body: 'На телефоне выберите микрофон клавиатуры. Проверьте текст перед сохранением.' });
        this.hooks.compose();
        return;
      }
      this.show({ mode: 'voice', title: 'Запись заметки', meta: 'Пример · 00:12',
        body: '«Нужно добавить синхронизацию заметок и проверить работу офлайн…»',
        hint: 'Нажатие — закрыть пример', canBack: true });
    }
  }
}
