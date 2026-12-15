import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { demoSource } from '../apps/even-app/src/demo.ts';
import {
  localDate, parsePreferences, widgetPage, visiblePages, type Note, type Preferences, type Source,
} from '../apps/even-app/src/model.ts';
import { Navigation, type Screen } from '../apps/even-app/src/navigation.ts';
import { VaultRequestError } from '../apps/even-app/src/vault-client.ts';

async function setup(source: Source = demoSource(), overrides: Partial<Preferences> = {}) {
  const pages = await source.pages(new AbortController().signal);
  const settings = { ...parsePreferences('', pages, true), ...overrides };
  const errors: unknown[] = [];
  const drafts: { note: Note; asTask: boolean }[] = [];
  let screen: Screen;
  let exits = 0;
  const display = {
    show(value: Screen) { screen = value; },
    close() { exits++; },
    dispose() {},
  };
  const navigation = new Navigation(display, source, settings, (error) => errors.push(error), (id) => {
    settings.favorites = settings.favorites.includes(id)
      ? settings.favorites.filter((entry) => entry !== id) : [...settings.favorites, id];
    navigation.update(pages, settings, true);
  }, { compose(note, asTask) { drafts.push({ note, asTask }); return true; } });
  navigation.update(pages, settings);
  await setImmediate();
  return { screen: () => screen, exits: () => exits, handle: navigation.handle.bind(navigation),
    navigation, drafts, errors, pages, settings };
}

test('Vault opens directly, reading and returning preserves selection and pagination', async () => {
  const { screen, handle, errors, exits } = await setup();
  assert.equal(screen().mode, 'list');
  assert.equal(screen().meta, '1 / 8');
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
  assert.equal(exits(), 0);
  handle({ type: 'back' });
  assert.equal(exits(), 1);
  assert.equal(screen().mode, 'list');
  assert.equal(screen().selected, 2);
  assert.deepEqual(errors, []);
});

test('quick input targets the open plan, restores cancelled selection and selects the saved task', async () => {
  const source = demoSource();
  const { screen, handle, drafts, navigation } = await setup(source);
  handle({ type: 'dictate' });
  assert.equal(drafts.length, 0);
  handle({ type: 'select', index: 1 });
  await setImmediate();
  handle({ type: 'next' });
  const selected = screen();
  handle({ type: 'dictate' });
  handle({ type: 'dictate' });
  assert.equal(screen().mode, 'status');
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].note.id, 'work');
  assert.equal(drafts[0].asTask, true);
  navigation.finishDraft();
  assert.equal(screen(), selected);
  handle({ type: 'dictate' });
  const updated = await source.append!(drafts[1].note, 'Сверить план', 'task', new AbortController().signal);
  navigation.finishDraft(updated);
  assert.equal(screen().mode, 'tasks');
  assert.equal(screen().items?.[screen().selected!].label, '[ ] Сверить план');
  assert.equal(screen().meta, '3/9');
  handle({ type: 'back' });
  assert.equal(screen().selected, 1);
  assert.equal(screen().items?.[1].detail, '3/9');
});

test('quick input respects read-only access and keeps the open page when writing is enabled', async () => {
  const source = demoSource();
  const append = source.append;
  delete source.append;
  const { screen, handle, drafts, navigation } = await setup(source);
  handle({ type: 'select', index: 3 });
  await setImmediate();
  handle({ type: 'next' });
  handle({ type: 'dictate' });
  assert.equal(drafts.length, 0);
  assert.match(screen().body!, /разрешите запись/u);
  handle({ type: 'back' });
  assert.equal(screen().meta, '2 / 3');
  handle({ type: 'dictate' });
  source.append = append;
  navigation.accessChanged();
  assert.equal(drafts[0].note.id, 'ideas');
  assert.equal(drafts[0].asTask, false);
  navigation.finishDraft(await append!(drafts[0].note, 'Новая идея', 'text', new AbortController().signal));
  assert.equal(screen().mode, 'reader');
  assert.match(screen().body!, /Новая идея/u);
  handle({ type: 'back' });
  assert.equal(screen().selected, 3);
});

test('hidden folders cannot be reached through favorites or the widget', async () => {
  const original = demoSource();
  const ids = new Set<string>();
  const { screen, pages, settings } = await setup({
    ...original,
    page(id, signal) { ids.add(id); return original.page(id, signal); },
  }, { widget: 'ideas', folders: ['Inbox'] });
  const visible = visiblePages(pages, settings);
  assert.equal(widgetPage(visible, settings), undefined);
  assert.deepEqual(screen().items?.map((row) => row.label), ['Мои идеи', 'Книги']);
  assert.deepEqual([...ids], ['inbox', 'books']);
});

test('empty folder selection is still the root page', async () => {
  const { screen, handle, exits } = await setup(demoSource(), { folders: [] });
  assert.match(screen().body!, /Выберите папки/u);
  handle({ type: 'back' });
  assert.equal(exits(), 1);
  assert.equal(screen().mode, 'list');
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
      return { ...note, tasks, progress: { completed: 8, total: tasks.length } };
    },
  });
  handle({ type: 'select', index: 0 });
  await setImmediate();
  assert.equal(screen().mode, 'tasks');
  handle({ type: 'next' });
  handle({ type: 'select' });
  handle({ type: 'select' });
  assert.equal(screen().meta, '7/15');
  assert.equal(screen().selected, 1);
  assert.deepEqual(changes, [1]);
  release();
  await setImmediate();
  assert.equal(screen().meta, '8/15');
  assert.equal(screen().selected, 1);
  assert.match(screen().items![1].label, /^\[x\]/u);
  for (let i = 0; i < 14; i++) handle({ type: 'next' });
  assert.equal(screen().items![3].label, 'Читать заметку');
  handle({ type: 'select' });
  assert.equal(screen().mode, 'reader');
  handle({ type: 'back' });
  assert.equal(screen().position?.index, 15);
  handle({ type: 'back' });
  assert.equal(screen().items?.[0].detail, '8/15');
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
  assert.equal(screen().items?.[0].detail, '7/15');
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
  const { screen } = await setup({
    ...source,
    async page(id, signal) {
      if (id === 'work') throw new VaultRequestError('Page missing', 404);
      return source.page(id, signal);
    },
  });
  assert.equal(screen().items?.[0].detail, '7/15');
  assert.equal(screen().items?.[1].detail, '');
  assert.equal(screen().items?.[2].detail, '2/6');
});

test('widget uses first visible page and migrates a saved shortcut without losing favorites', async () => {
  const { pages, settings } = await setup();
  assert.equal(localDate(new Date(2026, 0, 2, 0, 1)), '2026-01-02');
  assert.equal(widgetPage(visiblePages(pages, settings), settings)?.id, 'december');
  const old = JSON.stringify({ ...settings, widget: 'today', today: 'ideas', week: '' });
  assert.deepEqual(parsePreferences(old, pages, false), { ...settings, widget: 'ideas' });
  assert.deepEqual(parsePreferences(JSON.stringify(settings), pages, false), settings);
  assert.deepEqual(parsePreferences('{', pages, true), settings);
});
