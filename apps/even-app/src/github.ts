import type { PageSummary } from '../../../packages/shared/api.ts';
import { readMarkdown } from '../../../packages/shared/markdown.ts';
import { containsGitHubToken, githubTokenKind } from './github-token.ts';
import { appendMarkdown, folderOf, type EntryKind, type Note, type Source } from './model.ts';
import { VaultRequestError } from './vault-client.ts';

export interface GitHubSource extends Source {
  repository: string;
  branch: string;
  setWriting(enabled: boolean): void;
}

const maxPageBytes = 256 * 1024;
const invalidResponse = () => new VaultRequestError('GitHub вернул некорректные данные.');
const missing = () => new VaultRequestError('Страница недоступна. Обновите список.', 404);
const isSha = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);
const byName = new Intl.Collator('ru', { numeric: true });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkBranch(value: string) {
  if (!value || value.length > 255 || /[\s~^:?*\\[\x00-\x1f\x7f]|\.\.|@\{|^[-@]|[/.]$/u.test(value)
    || value.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new VaultRequestError('Проверьте название ветки GitHub.');
  }
  return value;
}

function repositoryName(value: string) {
  const name = value.trim().replace(/^https:\/\/github\.com\//iu, '').replace(/\/$/u, '').replace(/\.git$/iu, '');
  if (!/^[\w-]{1,39}\/[\w.-]{1,100}$/u.test(name) || /\/\.{1,2}$/u.test(name)) {
    throw new VaultRequestError('Укажите репозиторий в формате владелец/название.');
  }
  return name;
}

function errorMessage(response: Response, classic: boolean) {
  const code = response.status;
  if (code === 401) return 'Токен GitHub недействителен или просрочен.';
  if (code === 429 || (code === 403 && (response.headers.get('x-ratelimit-remaining') === '0' ||
    response.headers.has('retry-after')))) return 'Лимит запросов GitHub. Повторите позже.';
  if (code === 403 && classic) {
    return 'GitHub отказал в доступе. Проверьте права токена classic, правила организации и авторизацию SSO.';
  }
  if (code === 403) return 'GitHub отказал в доступе. Проверьте права Contents и правила ветки.';
  if (code === 404) return 'Проверьте репозиторий, ветку и доступ токена к этому репозиторию.';
  if (code === 409) return 'Версия файла изменилась. Обновите список и откройте страницу заново.';
  if (code === 422) return 'GitHub отклонил запрос. Проверьте ветку и обновите список.';
  return 'GitHub временно недоступен. Повторите позже.';
}

function decodeFile(file: Record<string, unknown>) {
  if (file.encoding !== 'base64' || typeof file.content !== 'string' || typeof file.size !== 'number'
    || file.size > maxPageBytes || file.content.length > 2 * maxPageBytes) throw invalidResponse();
  try {
    const bytes = Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0));
    if (bytes.length !== file.size) throw invalidResponse();
    // Keep an existing BOM so marker offsets and a later write round-trip exactly.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new VaultRequestError('Не удалось прочитать Markdown в кодировке UTF-8.');
  }
}

function summary(path: string): PageSummary {
  return { id: path, relativePath: path, title: path.slice(path.lastIndexOf('/') + 1, -3), updatedAt: '' };
}

function allowedFile(item: Record<string, unknown>): item is Record<string, unknown> & { path: string; sha: string } {
  if (item.type !== 'blob' || (item.mode !== '100644' && item.mode !== '100755') ||
    typeof item.size !== 'number' || item.size < 0 || item.size > maxPageBytes ||
    typeof item.path !== 'string' || !/\.md$/iu.test(item.path) || !isSha(item.sha)) return false;
  const parts = item.path.split('/');
  return parts.length <= 33 && parts.every((part) => part && !part.startsWith('.') && !/[\\\x00-\x1f]/u.test(part));
}

function fileUrl(path: string) {
  return '/contents/' + path.split('/').map(encodeURIComponent).join('/');
}

function encodeFile(markdown: string) {
  const bytes = new TextEncoder().encode(markdown);
  if (bytes.length > maxPageBytes) throw new VaultRequestError('Размер страницы превышает 256 КиБ.');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export async function connectGitHub(repo: string, branchName: string, token: string,
  signal: AbortSignal, writable = false): Promise<GitHubSource> {
  const repository = repositoryName(repo);
  if (containsGitHubToken(repository) || containsGitHubToken(branchName)) {
    throw new VaultRequestError('Вставьте токен только в поле «Токен GitHub».');
  }
  const kind = githubTokenKind(token);
  if (!kind) {
    throw new VaultRequestError('Введите личный токен GitHub вида github_pat_… (fine-grained) или ghp_… (classic).');
  }
  const base = 'https://api.github.com/repos/' + repository;
  const files = new Map<string, string>();

  async function request(path: string, signal: AbortSignal, data?: Record<string, unknown>) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      const response = await fetch(base + path, {
        method: data ? 'PUT' : 'GET', signal: controller.signal, credentials: 'omit',
        redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
          ...(data && { 'Content-Type': 'application/json' }),
        },
        body: data ? JSON.stringify(data) : undefined,
      });
      if (!response.ok) throw new VaultRequestError(errorMessage(response, kind === 'classic'), response.status);
      const value: unknown = await response.json().catch(() => undefined);
      if (!record(value)) throw invalidResponse();
      return value;
    } catch (error) {
      if (error instanceof VaultRequestError) throw error;
      throw new VaultRequestError(data ? 'GitHub не подтвердил запись. Проверьте результат перед повтором.'
        : 'Нет связи с GitHub. Проверьте интернет.');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }

  let name = branchName.trim();
  if (!name) {
    const info = await request('', signal);
    if (typeof info.default_branch !== 'string') throw invalidResponse();
    name = info.default_branch;
  }
  const branch = checkBranch(name);
  async function index(signal: AbortSignal) {
    const data = await request('/git/trees/' + encodeURIComponent(branch) + '?recursive=1', signal);
    if (data.truncated) throw new VaultRequestError('GitHub вернул неполный каталог. Выберите меньший репозиторий.');
    if (!Array.isArray(data.tree)) throw invalidResponse();
    const entries = new Map<string, string>();
    for (const item of data.tree) {
      if (record(item) && allowedFile(item)) entries.set(item.path, item.sha);
    }
    return entries;
  }

  async function pages(signal: AbortSignal) {
    const entries = await index(signal);
    signal.throwIfAborted();
    files.clear();
    for (const [path, sha] of entries) files.set(path, sha);
    return Array.from(files.keys(), summary).sort((a, b) =>
      byName.compare(a.title, b.title) || byName.compare(a.relativePath, b.relativePath));
  }

  async function read(path: string, signal: AbortSignal) {
    if (!files.has(path)) throw missing();
    const file = await request(fileUrl(path) + '?ref=' + encodeURIComponent(branch), signal).catch((error) => {
      if (error instanceof VaultRequestError && error.status === 404) throw missing();
      throw error;
    });
    if (file.path !== path || file.type !== 'file' || !isSha(file.sha) || file.submodule_git_url) throw missing();
    // The contents API may dereference a symlink. Re-check the tree when the blob changes.
    if (files.get(path) !== file.sha) {
      if ((await index(signal)).get(path) !== file.sha) throw missing();
      signal.throwIfAborted();
      files.set(path, file.sha);
    }
    return { markdown: decodeFile(file), revision: file.sha };
  }

  async function page(path: string, signal: AbortSignal): Promise<Note> {
    const { markdown, revision } = await read(path, signal);
    return { ...summary(path), revision, ...readMarkdown(markdown) };
  }

  async function commit(path: string, markdown: string, signal: AbortSignal, sha?: string) {
    const data = await request(fileUrl(path), signal, {
      branch, sha, content: encodeFile(markdown),
      message: sha ? 'Obsidian G2: update note' : 'Obsidian G2: new note',
    });
    const content = data.content;
    if (!record(content) || content.path !== path || !isSha(content.sha)) throw invalidResponse();
    files.set(path, content.sha);
    return content.sha;
  }

  async function setTask(note: Note, index: number, checked: boolean, signal: AbortSignal) {
    const { markdown, revision } = await read(note.id, signal);
    if (revision !== note.revision) {
      throw new VaultRequestError('Версия файла изменилась. Откройте страницу заново.', 409);
    }
    const task = readMarkdown(markdown).tasks[index];
    if (!task || !Number.isInteger(index) || task.text !== note.tasks[index]?.text ||
      task.checked !== note.tasks[index]?.checked || !/^[ xX]$/u.test(markdown[task.markerOffset])) {
      throw new VaultRequestError('Задача изменилась. Откройте страницу заново.', 409);
    }
    if (task.checked === checked) return note;
    const next = markdown.slice(0, task.markerOffset) + (checked ? 'x' : ' ') + markdown.slice(task.markerOffset + 1);
    const sha = await commit(note.id, next, signal, revision);
    return { ...summary(note.id), revision: sha, ...readMarkdown(next) };
  }

  // A retry after a lost PUT response succeeds only for the exact document we sent.
  const attempted = new WeakMap<Note, { text: string; kind: EntryKind; markdown: string }>();
  async function append(note: Note, text: string, kind: EntryKind, signal: AbortSignal) {
    if (!text.trim()) throw new VaultRequestError('Введите текст.');
    const { markdown, revision } = await read(note.id, signal);
    if (revision !== note.revision) {
      const previous = attempted.get(note);
      if (previous?.text === text && previous.kind === kind && previous.markdown === markdown) {
        return { ...summary(note.id), revision, ...readMarkdown(markdown) };
      }
      throw new VaultRequestError('Файл изменился. Скопируйте черновик и откройте страницу заново.', 409);
    }
    const next = appendMarkdown(markdown, text, kind);
    const parsed = readMarkdown(next);
    if (kind === 'task' && parsed.tasks.length !== note.tasks.length + 1) {
      throw new VaultRequestError('Не удалось добавить задачу. Проверьте разметку в конце заметки.');
    }
    attempted.set(note, { text, kind, markdown: next });
    const sha = await commit(note.id, next, signal, revision);
    return { ...summary(note.id), revision: sha, ...parsed };
  }

  async function createNote(folder: string, text: string, key: string, signal: AbortSignal) {
    if (!/^\d{4}-\d{2}-\d{2}-[\da-f]{20}$/u.test(key) || !text.trim() ||
      !Array.from(files.keys()).some((path) => folderOf(summary(path)) === folder)) {
      throw new VaultRequestError('Выберите доступную папку и введите текст заметки.');
    }
    const path = (folder === '/' ? '' : folder + '/') + 'G2-' + key + '.md';
    const markdown = text.trim() + '\n';
    try {
      // No SHA on create. Replaying a request cannot overwrite an existing file.
      await commit(path, markdown, signal);
    } catch (error) {
      if (!(error instanceof VaultRequestError) || ![409, 422].includes(error.status ?? 0)) throw error;
      const entries = await index(signal);
      if (!entries.has(path)) throw error;
      const file = await request(fileUrl(path) + '?ref=' + encodeURIComponent(branch), signal);
      if (file.sha !== entries.get(path) || file.path !== path || decodeFile(file) !== markdown) throw error;
      files.set(path, entries.get(path)!);
    }
    return summary(path);
  }

  const source: GitHubSource = {
    repository, branch, pages, page,
    setWriting(enabled) {
      if (enabled) Object.assign(source, { setTask, createNote, append });
      else {
        delete source.setTask;
        delete source.createNote;
        delete source.append;
      }
    },
  };
  source.setWriting(writable);
  return source;
}
