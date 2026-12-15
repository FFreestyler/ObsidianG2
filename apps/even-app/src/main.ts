import type { PageSummary } from '../../../packages/shared/api.ts';
import { browserDisplay } from './display.ts';
import { noteEditor } from './draft.ts';
import { connectEven, evenDisplay } from './even.ts';
import {
  canRememberGitHub, forgetGitHubLogin, readBookmark, rememberGitHubLogin, restoreGitHubLogin,
  type GitHubTarget, type SavedGitHub,
} from './github-login.ts';
import { githubTokenKind } from './github-token.ts';
import { counted, parsePreferences, visiblePages, type Note, type Preferences, type Source } from './model.ts';
import { Navigation, messageOf, setupScreen, type DisplayInput } from './navigation.ts';
import { readPreferences, renderChoices, renderPreferences } from './settings.ts';
import { bridgeUrl, vaultClient, VaultRequestError } from './vault-client.ts';
import { widgetPreview } from './widget.ts';

const element = (id: string) => document.getElementById(id)!;
const status = element('status');
const main = document.querySelector('main')!;
const form = document.querySelector<HTMLFormElement>('#connection')!;
const preferences = document.querySelector<HTMLFormElement>('#preferences')!;
const endpoint = document.querySelector<HTMLInputElement>('#endpoint')!;
const token = document.querySelector<HTMLInputElement>('#token')!;
const connect = document.querySelector<HTMLButtonElement>('#connect')!;
const demo = document.querySelector<HTMLButtonElement>('#demo')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
const save = document.querySelector<HTMLButtonElement>('#save')!;
const feedback = element('feedback');
const urlKey = 'obsidian-g2.bridge-url';
const githubKey = 'obsidian-g2.github';
const providerKey = 'obsidian-g2.last-provider';
const githubButton = document.querySelector<HTMLButtonElement>('#github')!;
const bridgeButton = document.querySelector<HTMLButtonElement>('#bridge')!;
const repository = document.querySelector<HTMLInputElement>('#repository')!;
const branch = document.querySelector<HTMLInputElement>('#branch')!;
const writable = document.querySelector<HTMLInputElement>('#writable')!;
const remember = document.querySelector<HTMLInputElement>('#remember')!;
const forgetToken = document.querySelector<HTMLButtonElement>('#forget-token')!;
const forgetLogin = document.querySelector<HTMLButtonElement>('#forget-login')!;
const sessionWrite = document.querySelector<HTMLButtonElement>('#session-write')!;
const newNote = document.querySelector<HTMLButtonElement>('#new-note')!;
let savedGitHub: SavedGitHub | undefined;

function matchingLogin() {
  if (endpoint.disabled && !token.value && savedGitHub?.login &&
    repository.value === savedGitHub.repository && branch.value === savedGitHub.branch) return savedGitHub;
}

function showPermission() {
  const saved = matchingLogin();
  token.required = !saved;
  token.placeholder = saved ? 'Токен сохранён' : endpoint.disabled ? 'github_pat_… или ghp_…' : '';
  forgetToken.hidden = !endpoint.disabled || !savedGitHub?.login;
  element('remember-row').hidden = Boolean(saved) || !canRememberGitHub();
  element('remember-info').textContent = saved ? 'Будет использован токен для этой ветки.'
    : !canRememberGitHub() ? 'Автовход недоступен. Токен останется в памяти до перезагрузки.'
    : remember.checked ? 'Токен будет зашифрован. Любой, кто откроет приложение в этом профиле, сможет читать заметки.'
    : 'Включай только на доверенном устройстве. После перезапуска доступ откроется на чтение.';
  if (!endpoint.disabled) {
    element('permission').textContent = '';
    return;
  }
  const kind = githubTokenKind(token.value.trim());
  let hint = saved ? '' : 'Подойдут токены fine-grained и classic. Для одного репозитория лучше выбрать fine-grained.';
  if (kind === 'classic') {
    hint = writable.checked
      ? 'Classic · Для записи в публичный репозиторий нужен public_repo, в приватный — repo.'
      : 'Classic · Для чтения публичного репозитория дополнительные права не нужны. Для приватного нужен repo.';
    hint += ' Право repo охватывает все доступные репозитории.';
  } else if (kind === 'fine-grained') {
    hint = 'Fine-grained · Contents → ' + (writable.checked ? 'Read and write.' : 'Read-only.');
  }
  if (writable.checked) hint += ' Каждое изменение создаст коммит в выбранной ветке.';
  element('permission').textContent = hint;
}

function chooseProvider(github: boolean) {
  githubButton.setAttribute('aria-pressed', String(github));
  bridgeButton.setAttribute('aria-pressed', String(!github));
  element('github-fields').hidden = element('github-hint').hidden = !github;
  element('bridge-fields').hidden = github;
  endpoint.disabled = github;
  repository.disabled = branch.disabled = !github;
  token.value = '';
  remember.checked = false;
  writable.checked = false;
  showPermission();
  element('token-label').textContent = github ? 'Токен GitHub' : 'Токен чтения';
  showStatus('');
}

function showStatus(message: string, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
}

function toggle(id: string, controlId: string, open: boolean) {
  element(id).hidden = !open;
  element(controlId).setAttribute('aria-expanded', String(open));
}

interface Connection {
  source: Source;
  storageKey: string;
  demo: boolean;
  github?: GitHubTarget;
  setWriting?: (enabled: boolean) => void;
  url?: string;
}

async function openSource(useDemo: boolean, signal: AbortSignal, saved?: SavedGitHub): Promise<Connection> {
  const prefix = 'obsidian-g2.settings.';
  if (useDemo && import.meta.env.DEV) {
    return { source: (await import('./demo.ts')).demoSource(), storageKey: prefix + 'demo', demo: true };
  }
  if (endpoint.disabled) {
    if (location.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      throw new VaultRequestError('Для GitHub откройте приложение через HTTPS, на localhost или из установленного пакета.');
    }
    const { connectGitHub } = await import('./github.ts');
    const secret = saved ? await restoreGitHubLogin(saved).catch(() => {
      throw new VaultRequestError('Сохранённый вход недоступен. Введите токен заново.', 401);
    }) : token.value.trim();
    signal.throwIfAborted();
    const source = await connectGitHub(saved?.repository ?? repository.value, saved?.branch ?? branch.value,
      secret, signal, writable.checked);
    const github = { repository: source.repository, branch: source.branch };
    const key = prefix + 'github/' + github.repository.toLowerCase() + '/' + github.branch;
    return { source, github, storageKey: key, demo: false, setWriting: source.setWriting };
  }
  const url = bridgeUrl(endpoint.value.trim());
  return { source: vaultClient(url, token.value.trim()), url, storageKey: prefix + url, demo: false };
}

interface Session extends Connection {
  pages: PageSummary[];
  settings: Preferences;
  navigation: Navigation;
}

async function start() {
  const bridge = await connectEven();
  let active: Session | undefined;
  let request: AbortController | undefined;
  let saving = Promise.resolve();
  const dispatch = (event: DisplayInput) => {
    if (active) {
      if (editor.visible) {
        if (event.type === 'back') editor.back();
        return;
      }
      active.navigation.handle(event);
    }
    else if (event.type === 'back') display.close();
  };
  const display = bridge
    ? await evenDisplay(bridge, setupScreen(), dispatch, () => showStatus('Не удалось обновить дисплей.', true))
    : browserDisplay(dispatch, () => {
      reset();
      showStatus('Просмотр завершён.');
    });
  const dashboard = bridge ? undefined : widgetPreview(reportFailure);
  const editor = noteEditor((page) => {
    if (!active) return;
    if (!active.pages.some((entry) => entry.id === page.id)) active.pages.push(page);
    active.pages.sort((a, b) => a.title.localeCompare(b.title, 'ru', { numeric: true }));
    renderPreferences(active.pages, active.settings);
    redraw(active);
    refresh.disabled = save.disabled = preferences.hidden = false;
    sessionWrite.disabled = false;
    showStatus('Заметка сохранена в GitHub.');
  }, (updated) => {
    refresh.disabled = save.disabled = sessionWrite.disabled = preferences.hidden = false;
    active?.navigation.finishDraft(updated);
    if (updated) showStatus(active?.demo ? 'Добавлено в демо до перезагрузки.' : 'Страница обновлена в GitHub.');
  });
  main.classList.toggle('browser', !bridge);

  function beginDraft() {
    showStatus('');
    refresh.disabled = save.disabled = sessionWrite.disabled = preferences.hidden = true;
    toggle('actions', 'options', false);
  }

  function quickInput(note: Note, asTask: boolean) {
    if (!active?.source.append || editor.visible || refresh.disabled || save.disabled) return false;
    const page = active.pages.find((entry) => entry.id === note.id);
    if (!page) return false;
    beginDraft();
    editor.append(active.source.append, note, page.relativePath, asTask, active.github?.branch);
    return true;
  }

  function compose() {
    if (!active?.github || !active.source.createNote || !active.settings.folders.includes(active.settings.destination)) {
      showStatus('Выберите папку для заметок и сохраните настройки.', true);
      return;
    }
    if (refresh.disabled || save.disabled || editor.visible) return;
    beginDraft();
    editor.open(active.source.createNote, active.settings.destination, active.github.branch);
  }

  // The simulator can drop SDK preferences between launches of the same
  // WebView profile. Mirror GitHub settings only, never the token or the key.
  function mirror(key: string) {
    return key === githubKey || key === providerKey || key.startsWith('obsidian-g2.settings.github/');
  }

  async function get(key: string) {
    if (bridge) {
      const value = await bridge.getLocalStorage(key);
      if (value || !mirror(key)) return value;
    }
    return localStorage.getItem(key) ?? '';
  }

  async function put(key: string, value: string) {
    if (bridge && !await bridge.setLocalStorage(key, value)) throw new Error('Storage write failed');
    if (!bridge || mirror(key)) {
      try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
      } catch (error) {
        if (!bridge || !value) throw error;
      }
    }
  }

  function store(key: string, value: string) {
    const write = saving.then(() => put(key, value));
    saving = write.catch(() => {});
    return write;
  }

  async function forgetLoginOnly() {
    if (!savedGitHub?.login) return;
    const { repository, branch } = savedGitHub;
    savedGitHub = { repository, branch };
    remember.checked = false;
    forgetLogin.hidden = true;
    showPermission();
    await Promise.all([store(githubKey, JSON.stringify(savedGitHub)), forgetGitHubLogin()]);
  }

  async function rememberConnection(connection: Connection, restored: boolean) {
    let warning = '';
    if (connection.github && !restored) {
      const previous = savedGitHub;
      savedGitHub = connection.github;
      if (remember.checked) {
        try {
          savedGitHub = await rememberGitHubLogin(connection.github, token.value.trim());
        } catch {
          warning = 'Автовход не сохранился. При следующем входе потребуется токен.';
        }
      }
      if (!savedGitHub.login && (previous?.login || remember.checked)) {
        await forgetGitHubLogin().catch(() => {
          warning = 'Автовход недоступен. Проверьте настройки хранилища устройства.';
        });
      }
      try {
        await store(githubKey, JSON.stringify(savedGitHub));
      } catch {
        await forgetLoginOnly().catch(() => {});
        return 'Не удалось сохранить подключение. При следующем входе потребуется токен.';
      }
    } else if (connection.url) {
      await store(urlKey, connection.url);
    }
    await store(providerKey, connection.github ? 'github' : 'bridge');
    return warning;
  }

  function showGitHubAccess(session: Session) {
    const { github, source } = session;
    sessionWrite.hidden = !github;
    forgetLogin.hidden = !github || !savedGitHub?.login;
    if (github) {
      element('host').textContent = 'GitHub · ' + github.branch + (source.setTask ? ' · Запись включена' : ' · Чтение');
      sessionWrite.textContent = source.setTask ? 'Отключить запись' : 'Разрешить запись на этот сеанс';
    }
  }

  function showConnection(connected: boolean) {
    form.hidden = connected;
    preferences.hidden = !connected;
    element('connected').hidden = !connected;
    element('previews').hidden = !connected || Boolean(bridge);
    main.classList.toggle('previewing', connected && !bridge);
    toggle('actions', 'options', false);
    feedback.textContent = '';
    save.disabled = false;
  }

  function reset() {
    request?.abort();
    active?.navigation.cancel();
    active = undefined;
    dashboard?.clear();
    editor.clear();
    token.value = '';
    remember.checked = false;
    writable.checked = false;
    showPermission();
    for (const id of ['folders', 'widget', 'destination', 'count', 'host', 'preview']) {
      element(id).replaceChildren();
    }
    showConnection(false);
    display.show(setupScreen());
    busy(false);
  }

  function reportFailure(error: unknown, restored = false) {
    const message = messageOf(error);
    if (error instanceof VaultRequestError && error.status === 401) {
      if (restored || active?.github) {
        void forgetLoginOnly().catch(() => showStatus('Не удалось очистить сохранённый вход.', true));
      }
      if (!editor.visible) {
        reset();
        display.show(setupScreen(message));
      }
    } else if (active && !(error instanceof VaultRequestError && error.status)) {
      element('count').textContent = 'Не удалось обновить данные';
      element('count').dataset.error = 'true';
    }
    showStatus(message, true);
  }

  function redraw(session: Session) {
    const { pages, settings, source, navigation } = session;
    const visible = visiblePages(pages, settings);
    newNote.hidden = !source.createNote;
    newNote.disabled = !settings.folders.includes(settings.destination);
    const selecting = session.github && pages.length && !visible.length;
    const count = counted(selecting ? pages.length : visible.length, ['страница', 'страницы', 'страниц']);
    element('folder-hint').hidden = !selecting;
    element('count').textContent = (session.demo ? 'Демо · ' : selecting ? 'В репозитории · ' : 'Подключено · ') + count;
    element('count').dataset.error = 'false';
    navigation.update(pages, settings);
    dashboard?.show(source, visible, settings);
  }

  function persist(session: Session, settings: Preferences, favoriteOnly: boolean) {
    save.disabled = true;
    feedback.textContent = '';
    void store(session.storageKey, JSON.stringify(settings)).then(() => {
      if (session !== active) return;
      session.settings = settings;
      if (favoriteOnly) {
        session.navigation.update(session.pages, settings, true);
        if (!settings.widget) dashboard?.show(session.source, visiblePages(session.pages, settings), settings);
        feedback.textContent = 'Избранное обновлено';
      } else {
        redraw(session);
        feedback.textContent = 'Настройки сохранены на этом устройстве';
      }
      feedback.dataset.error = 'false';
    }).catch(() => {
      if (session !== active) return;
      feedback.dataset.error = 'true';
      feedback.textContent = 'Не удалось сохранить настройки.';
    }).finally(() => {
      if (session === active && !editor.visible) save.disabled = false;
    });
  }

  function favorite(id: string) {
    if (!active || save.disabled) return;
    const settings = active.settings;
    const favorites = new Set(settings.favorites);
    if (favorites.has(id)) favorites.delete(id);
    else favorites.add(id);
    persist(active, { ...settings, favorites: [...favorites] }, true);
  }

  function busy(value: boolean) {
    connect.disabled = demo.disabled = refresh.disabled = githubButton.disabled = bridgeButton.disabled = value;
    writable.disabled = remember.disabled = forgetToken.disabled = sessionWrite.disabled = value;
    for (const field of [repository, branch, endpoint, token]) field.readOnly = value;
  }

  async function load(useDemo: boolean) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    const initial = !active && !useDemo;
    const saved = initial ? matchingLogin() : undefined;
    busy(true);
    showStatus(useDemo ? 'Загрузка примеров…' : endpoint.disabled ? 'Подключение к GitHub…' : 'Подключение к Vault Bridge…');
    try {
      const connection = active ?? await openSource(useDemo, signal, saved);
      const { source, storageKey, github, url } = connection;
      const pages = await source.pages(signal);
      if (signal.aborted) return;
      await saving;
      const settings = parsePreferences(await get(storageKey).catch(() => ''), pages, useDemo, Boolean(github));
      if (signal.aborted) return;
      const warning = initial ? await rememberConnection(connection, Boolean(saved))
        .catch(() => 'Не удалось сохранить последнее подключение.') : '';
      if (signal.aborted) return;
      active?.navigation.cancel();
      const navigation = new Navigation(display, source, settings, reportFailure, favorite, {
        compose: github || useDemo ? quickInput : undefined,
        writing(value) {
          if (active?.source !== source) return;
          refresh.disabled = save.disabled = newNote.disabled = sessionWrite.disabled = value;
        },
        changed() {
          if (!active || active.source !== source) return;
          showStatus('');
          dashboard?.show(source, visiblePages(active.pages, active.settings), active.settings);
        },
      });
      active = { ...connection, pages, settings, navigation };
      token.value = '';
      remember.checked = false;
      if (url) endpoint.value = url;
      if (github) {
        repository.value = github.repository;
        branch.value = github.branch;
      }
      element('vault-name').textContent = github?.repository ?? (useDemo ? 'Тестовый Vault' : 'Мой Vault');
      element('host').textContent = url ? new URL(url).host : 'Локальные примеры';
      showGitHubAccess(active);
      showConnection(true);
      showStatus(warning, Boolean(warning));
      renderPreferences(pages, settings);
      redraw(active);
    } catch (error) {
      if (!signal.aborted) {
        if (!active) showConnection(false);
        reportFailure(error, Boolean(saved));
      }
    } finally {
      if (request === controller) busy(false);
    }
  }

  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    request?.abort();
    active?.navigation.cancel();
    dashboard?.clear();
    editor.clear();
    display.dispose();
  });
  form.onsubmit = (event) => { event.preventDefault(); void load(false); };
  writable.onchange = remember.onchange = showPermission;
  token.oninput = repository.oninput = branch.oninput = showPermission;
  newNote.onclick = compose;
  githubButton.onclick = () => { if (!endpoint.disabled) chooseProvider(true); };
  bridgeButton.onclick = () => { if (endpoint.disabled) chooseProvider(false); };
  demo.onclick = () => { void load(true); };
  element('options').onclick = () => toggle('actions', 'options', element('actions').hidden);
  refresh.onclick = () => { if (active) void load(active.demo); };
  sessionWrite.onclick = () => {
    if (!active?.setWriting || editor.visible || save.disabled) return;
    active.setWriting(!active.source.setTask);
    showGitHubAccess(active);
    toggle('actions', 'options', false);
    newNote.hidden = !active.source.createNote;
    active.navigation.accessChanged();
    showStatus(active.source.setTask ? 'Запись включена до перезагрузки. Изменения создают коммиты.' : 'Только чтение.');
  };
  forgetToken.onclick = forgetLogin.onclick = () => {
    toggle('actions', 'options', false);
    void forgetLoginOnly().then(() => showStatus('Автовход отключён. Репозиторий и ветка сохранены.'))
      .catch(() => showStatus('Не удалось полностью очистить сохранённый вход.', true));
  };
  element('disconnect').onclick = () => {
    if (!active) return;
    const session = active;
    const eraseLogin = session.github && savedGitHub?.login;
    if (session.github) savedGitHub = undefined;
    reset();
    if (session.github) repository.value = branch.value = '';
    if (session.url) endpoint.value = '';
    if (import.meta.env.DEV && location.search === '?demo=1') history.replaceState(null, '', location.pathname);
    showStatus('Vault отключён.');
    const clear = session.demo ? [] : [store(session.github ? githubKey : urlKey, ''), store(session.storageKey, ''),
      store(providerKey, '')];
    if (eraseLogin) clear.push(forgetGitHubLogin());
    void Promise.all(clear).catch(() => {
      if (!active) showStatus('Vault отключён. Не удалось очистить настройки.', true);
    });
  };

  preferences.onchange = (event) => {
    if (!active) return;
    feedback.textContent = '';
    const draft = readPreferences(active.settings);
    if (event.target instanceof HTMLInputElement) renderChoices(active.pages, draft);
    if (event.target !== element('language') && event.target !== element('destination')) {
      dashboard?.show(active.source, visiblePages(active.pages, draft), draft);
    }
  };
  preferences.onsubmit = (event) => {
    event.preventDefault();
    if (active && !save.disabled) persist(active, readPreferences(active.settings), false);
  };

  endpoint.value = await get(urlKey).catch(() => '');
  savedGitHub = readBookmark(await get(githubKey).catch(() => ''));
  if (savedGitHub) {
    repository.value = savedGitHub.repository;
    branch.value = savedGitHub.branch;
  }
  const last = await get(providerKey).catch(() => '');
  chooseProvider(last === 'bridge' && endpoint.value ? false : Boolean(repository.value) || !endpoint.value);
  if (import.meta.env.DEV) {
    endpoint.placeholder = location.origin + '/vault-api';
    demo.hidden = false;
  }
  showConnection(false);
  showStatus('');
  if (import.meta.env.DEV && new URLSearchParams(location.search).get('demo') === '1') {
    await load(true);
  } else if (matchingLogin()) {
    form.hidden = true;
    await load(false);
  }
}

void start().catch(() => showStatus('Не удалось запустить интерфейс Even Hub.', true));
