import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { demoSource } from '../apps/even-app/src/demo.ts';
import {
  localDate, parsePreferences, resolvePage, visiblePages, type Note, type Preferences, type Source,
} from '../apps/even-app/src/model.ts';
import { Navigation, type Screen } from '../apps/even-app/src/navigation.ts';
import { VaultRequestError } from '../apps/even-app/src/vault-client.ts';

async function setup(source: Source = demoSource(), overrides: Partial<Preferences> = {}) {
  const pages = await source.pages(new AbortController().signal);
  const settings = { ...parsePreferences('', pages, true), ...overrides };
  const errors: unknown[] = [];
  let screen: Screen;
  const display = {
    show(value: Screen) { screen = value; },
    close() {},
    dispose() {},
  };
  const navigation = new Navigation(display, source, true, settings, (error) => errors.push(error), (id) => {
    settings.favorites = settings.favorites.includes(id)
      ? settings.favorites.filter((entry) => entry !== id) : [...settings.favorites, id];
    navigation.update(pages, settings, true);
  });
  navigation.update(pages, settings);
  await setImmediate();
  return { screen: () => screen, handle: navigation.handle.bind(navigation), errors, pages, settings };
}

test('home shows task counts, reading and returning preserves selection and pagination', async () => {
  const { screen, handle, errors } = await setup();
  assert.deepEqual(screen().items?.map((row) => row.detail), ['2/5', '4/12', '›', undefined]);
  handle({ type: 'select', index: 2 });
  await setImmediate();
  assert.deepEqual(screen().items?.map((row) => row.detail), ['7/15', '3/8', '2/6', '']);
  handle({ type: 'select', index: 3 });
  await setImmediate();
  assert.equal(screen().title, 'Идеи проектов');
  assert.equal(screen().meta, '1 / 3');
  handle({ type: 'next' });
  assert.equal(screen().meta, '2 / 3');
  handle({ type: 'back' });
  assert.equal(screen().meta, '4 / 8');
  assert.equal(screen().selected, 3);
  handle({ type: 'next' });
  assert.equal(screen().items?.[3].label, 'Мои идеи');
  handle({ type: 'favorite' });
  assert.equal(screen().items?.[2].label, 'Мои идеи');
  assert.equal(screen().items?.[2].favorite, true);
  assert.equal(screen().selected, 2);
  handle({ type: 'back' });
  assert.equal(screen().selected, 2);
  handle({ type: 'select', index: 3 });
  assert.equal(screen().mode, 'voice');
  assert.match(screen().meta!, /Пример/u);
  handle({ type: 'select' });
  assert.equal(screen().mode, 'home');
  assert.deepEqual(errors, []);
});

test('hidden folders cannot be reached through saved shortcuts, favorites, or the widget', async () => {
  const original = demoSource();
  const ids = new Set<string>();
  const { screen, handle, pages, settings } = await setup({
    ...original,
    page(id, signal) { ids.add(id); return original.page(id, signal); },
  }, { today: 'work', widget: 'ideas', folders: ['Inbox'] });
  const visible = visiblePages(pages, settings);
  assert.equal(resolvePage(settings.widget, visible, settings), undefined);
  handle({ type: 'select' });
  assert.match(screen().body!, /Страница не найдена/u);
  handle({ type: 'back' });
  handle({ type: 'select', index: 2 });
  assert.deepEqual(screen().items?.map((row) => row.label), ['Мои идеи', 'Книги']);
  assert.deepEqual([...ids], ['inbox', 'books']);
});

test('empty folder selection has a way back to home', async () => {
  const { screen, handle } = await setup(demoSource(), { folders: [] });
  handle({ type: 'select', index: 2 });
  assert.match(screen().body!, /нет заметок/u);
  handle({ type: 'back' });
  assert.equal(screen().mode, 'home');
});

test('one task gesture sends one desired state, waits for confirmation and preserves the cursor', async () => {
  const changes: number[] = [];
  let release!: () => void;
  const { screen, handle } = await setup({
    ...demoSource(),
    async setTask(note, index, checked) {
      changes.push(index);
      assert.equal(checked, true);
      await new Promise<void>((resolve) => { release = resolve; });
      const tasks = note.tasks.map((task, i) => i === index ? { ...task, checked } : task);
      return { ...note, tasks, progress: { completed: 3, total: tasks.length } };
    },
  });
  handle({ type: 'select', index: 0 });
  await setImmediate();
  assert.equal(screen().mode, 'tasks');
  handle({ type: 'next' });
  handle({ type: 'select' });
  handle({ type: 'select' });
  assert.equal(screen().meta, '2/5');
  assert.equal(screen().selected, 1);
  assert.deepEqual(changes, [1]);
  release();
  await setImmediate();
  assert.equal(screen().meta, '3/5');
  assert.equal(screen().selected, 1);
  assert.match(screen().items![1].label, /^\[x\]/u);
  for (let i = 0; i < 4; i++) handle({ type: 'next' });
  assert.equal(screen().items![3].label, 'Читать заметку');
  handle({ type: 'select' });
  assert.equal(screen().mode, 'reader');
  handle({ type: 'back' });
  assert.equal(screen().position?.index, 5);
  handle({ type: 'back' });
  assert.equal(screen().items?.[0].detail, '3/5');
});

test('rejected commits show a conflict and never change task counts', async () => {
  const { screen, handle, errors } = await setup({
    ...demoSource(),
    async setTask() { throw new VaultRequestError('Конфликт', 409); },
  });
  handle({ type: 'select', index: 0 });
  await setImmediate();
  handle({ type: 'select' });
  await setImmediate();
  assert.equal(screen().body, 'Конфликт');
  assert.equal(errors.length, 1);
  handle({ type: 'back' });
  await setImmediate();
  assert.equal(screen().items?.[0].detail, '2/5');
});

test('stale responses after back cannot restore a reader', async () => {
  const source = demoSource();
  let deliver!: (note: Note) => void;
  let readerSignal!: AbortSignal;
  const { screen, handle } = await setup({
    ...source,
    page(id, signal) {
      if (id !== 'ideas') return source.page(id, signal);
      readerSignal = signal;
      return new Promise<Note>((resolve) => { deliver = resolve; });
    },
  });
  handle({ type: 'select', index: 2 });
  handle({ type: 'select', index: 3 });
  const reader = readerSignal;
  const completeReader = deliver;
  handle({ type: 'back' });
  assert.equal(reader.aborted, true);
  completeReader(await source.page('ideas', new AbortController().signal));
  await setImmediate();
  assert.equal(screen().mode, 'list');
  assert.equal(screen().selected, 3);
});

test('a removed note does not suppress counts for other pages', async () => {
  const source = demoSource();
  const { screen, handle } = await setup({
    ...source,
    async page(id, signal) {
      if (id === 'daily') throw new VaultRequestError('Page missing', 404);
      return source.page(id, signal);
    },
  });
  assert.equal(screen().meta, 'Демо');
  handle({ type: 'select', index: 2 });
  await setImmediate();
  assert.equal(screen().items?.[0].detail, '7/15');
});

test('date-based shortcut uses the local calendar and allows an explicit page instead', async () => {
  const { pages, settings } = await setup();
  const date = new Date(2026, 0, 2, 0, 1);
  assert.equal(localDate(date), '2026-01-02');
  const daily = { ...pages[0], id: 'jan', relativePath: 'Daily Notes/2026-01-02.md' };
  const all = [daily, ...pages];
  assert.equal(resolvePage('today', all, settings, date)?.id, 'jan');
  assert.equal(resolvePage('today', all, { ...settings, today: 'ideas' }, date)?.id, 'ideas');
  assert.equal(resolvePage('week', all, settings, date)?.id, 'weekly');
  assert.deepEqual(parsePreferences('{', pages, true), settings);
});
