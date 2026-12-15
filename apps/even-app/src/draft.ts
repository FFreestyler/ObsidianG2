import type { PageSummary } from '../../../packages/shared/api.ts';
import { folderLabel, localDate, type Note, type Source } from './model.ts';
import { messageOf } from './navigation.ts';

function operationKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return localDate(new Date()) + '-' + Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
}

type Draft = { create: NonNullable<Source['createNote']>; folder: string; key: string } |
  { append: NonNullable<Source['append']>; note: Note; demo: boolean };

export function noteEditor(onCreated: (page: PageSummary) => void, onFinished: (note?: Note) => void) {
  const form = document.querySelector<HTMLFormElement>('#draft')!;
  const text = document.querySelector<HTMLTextAreaElement>('#draft-text')!;
  const result = document.getElementById('draft-result')!;
  const target = document.getElementById('draft-folder')!;
  const submit = document.querySelector<HTMLButtonElement>('#publish')!;
  const cancel = document.querySelector<HTMLButtonElement>('#cancel-draft')!;
  const title = document.getElementById('draft-title')!;
  const format = document.getElementById('draft-format')!;
  const kind = document.querySelector<HTMLSelectElement>('#draft-kind')!;
  let draft: Draft | undefined;
  let request: AbortController | undefined;

  function busy(value: boolean) {
    submit.disabled = cancel.disabled = kind.disabled = text.readOnly = value;
    submit.textContent = value ? 'Сохранение…' : draft && 'append' in draft
      ? draft.demo ? 'Добавить в демо' : 'Добавить в GitHub' : 'Сохранить в GitHub';
  }

  function clear() {
    request?.abort();
    request = undefined;
    draft = undefined;
    text.value = result.textContent = target.textContent = '';
    form.hidden = true;
    busy(false);
  }

  function open(create: NonNullable<Source['createNote']>, folder: string, branch: string) {
    draft = { create, folder, key: operationKey() };
    title.textContent = 'Новая заметка';
    target.textContent = 'GitHub · ' + branch + ' · ' + folderLabel(folder);
    format.hidden = true;
    show();
  }

  function append(save: NonNullable<Source['append']>, note: Note, path: string, asTask: boolean, branch?: string) {
    draft = { append: save, note, demo: !branch };
    title.textContent = 'Голосовой ввод';
    target.textContent = (branch ? 'GitHub · ' + branch : 'Демо · до перезагрузки') + ' · ' + path;
    kind.value = asTask ? 'task' : 'text';
    format.hidden = false;
    show();
  }

  function show() {
    busy(false);
    form.hidden = false;
    text.focus();
    form.scrollIntoView({ block: 'center' });
  }

  cancel.onclick = () => { clear(); onFinished(); };
  function back() {
    if (request) return;
    if (!text.value.trim()) cancel.click();
    else result.textContent = 'Сохраните текст или нажмите «Отмена» на телефоне.';
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!draft || request) return;
    if (!text.value.trim()) {
      result.textContent = 'Заметка пуста.';
      return;
    }
    const controller = new AbortController();
    request = controller;
    result.textContent = '';
    busy(true);
    try {
      if ('append' in draft) {
        const updated = await draft.append(draft.note, text.value, kind.value === 'task' ? 'task' : 'text', controller.signal);
        if (controller.signal.aborted) return;
        clear();
        onFinished(updated);
      } else {
        const page = await draft.create(draft.folder, text.value, draft.key, controller.signal);
        if (controller.signal.aborted) return;
        clear();
        onCreated(page);
      }
    } catch (error) {
      if (!controller.signal.aborted) result.textContent = messageOf(error);
    } finally {
      if (request === controller) {
        request = undefined;
        busy(false);
      }
    }
  };
  return { open, append, back, clear, get visible() { return !form.hidden; } };
}
