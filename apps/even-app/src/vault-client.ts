/// <reference types="vite/client" />
import manifest from '../app.json' with { type: 'json' };
import type { PageSummary, VaultPage } from '../../../packages/shared/api.ts';
import { containsGitHubToken } from './github-token.ts';

const allowedOrigins = manifest.permissions.find((permission) => permission.name === 'network')?.whitelist ?? [];

export class VaultRequestError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export function bridgeUrl(value: string) {
  const invalid = 'Укажите адрес Vault Bridge без параметров и учётных данных.';
  let url: URL;
  try { url = new URL(value); } catch { throw new VaultRequestError(invalid); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
    containsGitHubToken(value)) {
    throw new VaultRequestError(invalid);
  }
  const pathname = url.pathname.replace(/\/+$/u, '');
  const localPreview = import.meta.env.DEV && ((url.origin === location.origin && pathname === '/vault-api') ||
    (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && pathname === ''));
  if (!localPreview && (url.protocol !== 'https:' || url.hostname === 'api.github.com' || !allowedOrigins.includes(url.origin))) {
    throw new VaultRequestError('Этот адрес не разрешён в манифесте Even Hub.');
  }
  return url.origin + pathname;
}

function isPageSummary(value: unknown): value is PageSummary {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<PageSummary>;
  return typeof page.id === 'string' && /^[\w-]{43}$/u.test(page.id) &&
    typeof page.title === 'string' && typeof page.relativePath === 'string' && typeof page.updatedAt === 'string';
}

export function vaultClient(url: string, token: string) {
  if (containsGitHubToken(token)) throw new VaultRequestError('Для токена GitHub выберите подключение GitHub.');
  if (!/^[\w.-]{32,256}$/u.test(token)) throw new VaultRequestError('Введите токен чтения Vault Bridge.');

  async function get(path: string, signal: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      const response = await fetch(url + path, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
      });
      if (response.status === 401) throw new VaultRequestError('Токен недействителен или просрочен.', 401);
      if (response.status === 404) throw new VaultRequestError('Страница или адрес недоступны.', 404);
      if (!response.ok) throw new VaultRequestError('Vault Bridge не смог прочитать данные.', response.status);
      if (!response.headers.get('content-type')?.includes('application/json')) {
        throw new VaultRequestError('По этому адресу нет API Vault Bridge.');
      }
      try {
        return await response.json();
      } catch {
        throw new VaultRequestError('Vault Bridge вернул непонятный ответ.');
      }
    } catch (error) {
      if (error instanceof VaultRequestError) throw error;
      throw new VaultRequestError('Нет связи с Vault Bridge. Проверьте адрес и сеть.');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }

  return {
    async pages(signal: AbortSignal): Promise<PageSummary[]> {
      const result = await get('/pages', signal) as { pages?: unknown } | null;
      if (!Array.isArray(result?.pages) || !result.pages.every(isPageSummary)) {
        throw new VaultRequestError('Vault Bridge вернул неверный список страниц.');
      }
      return result.pages;
    },
    async page(id: string, signal: AbortSignal): Promise<VaultPage> {
      const result = await get(`/pages/${encodeURIComponent(id)}`, signal);
      if (!isPageSummary(result) || result.id !== id || !('text' in result) || typeof result.text !== 'string' ||
        !('tasks' in result) || !Array.isArray(result.tasks) ||
        !result.tasks.every((task) => typeof task?.text === 'string' && typeof task.checked === 'boolean') ||
        !('progress' in result) || !result.progress || typeof result.progress !== 'object' ||
        !('total' in result.progress) || result.progress.total !== result.tasks.length ||
        !('completed' in result.progress) ||
        result.progress.completed !== result.tasks.filter((task) => task.checked).length) {
        throw new VaultRequestError('Vault Bridge вернул неверный текст страницы.');
      }
      return result as VaultPage;
    },
  };
}
