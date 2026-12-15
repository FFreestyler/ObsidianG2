import type { PageSummary } from '../../../packages/shared/api.ts';
import { folderLabel, localDate, type Source } from './model.ts';
import { messageOf } from './navigation.ts';

function operationKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return localDate(new Date()) + '-' + Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
}

export function noteEditor(onCreated: (page: PageSummary) => void, onCancel: () => void) {
  const form = document.querySelector<HTMLFormElement>('#draft')!;
  const text = document.querySelector<HTMLTextAreaElement>('#draft-text')!;
  const result = document.getElementById('draft-result')!;
  const target = document.getElementById('draft-folder')!;
  const submit = document.querySelector<HTMLButtonElement>('#publish')!;
  const cancel = document.querySelector<HTMLButtonElement>('#cancel-draft')!;
  let draft: { create: NonNullable<Source['createNote']>; folder: string; key: string } | undefined;
  let request: AbortController | undefined;

  function busy(value: boolean) {
    submit.disabled = cancel.disabled = text.readOnly = value;
    submit.textContent = value ? 'Сохранение…' : 'Сохранить в GitHub';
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
    if (!draft) draft = { create, folder, key: operationKey() };
    target.textContent = 'GitHub · ' + branch + ' · ' + folderLabel(draft.folder);
    form.hidden = false;
    text.focus();
    form.scrollIntoView({ block: 'center' });
  }

  cancel.onclick = () => { clear(); onCancel(); };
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
      const page = await draft.create(draft.folder, text.value, draft.key, controller.signal);
      if (controller.signal.aborted) return;
      clear();
      onCreated(page);
    } catch (error) {
      if (!controller.signal.aborted) result.textContent = messageOf(error);
    } finally {
      if (request === controller) {
        request = undefined;
        busy(false);
      }
    }
  };
  return { open, clear, get visible() { return !form.hidden; } };
}
