import { containsGitHubToken, githubTokenKind } from './github-token.ts';

export interface GitHubTarget {
  repository: string;
  branch: string;
}

export interface SavedGitHub extends GitHubTarget {
  login?: string;
}

interface SealedLogin {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}

export interface LoginStore {
  read(): Promise<SealedLogin | undefined>;
  write(record: SealedLogin | undefined): Promise<void>;
}

export function readBookmark(value: string): SavedGitHub | undefined {
  try {
    const { repository, branch, login } = JSON.parse(value);
    if (typeof repository !== 'string' || typeof branch !== 'string' ||
      containsGitHubToken(repository) || containsGitHubToken(branch)) return;
    const target = { repository, branch };
    return typeof login === 'string' && /^[a-f0-9]{32}$/u.test(login) && repository && branch
      ? { ...target, login } : target;
  } catch {
    return undefined;
  }
}

export function canRememberGitHub() {
  try {
    return window.isSecureContext && Boolean(window.crypto?.subtle && window.indexedDB);
  } catch {
    return false;
  }
}

// Only the encrypted token and a non-exportable key go into IndexedDB. The
// separate settings record supplies the random binding and exact repository.
async function useDatabase<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('obsidian-g2.sign-in', 1);
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      reject(new Error('Login storage unavailable'));
    }, 4000);
    request.onupgradeneeded = () => request.result.createObjectStore('credentials');
    request.onerror = () => {
      clearTimeout(timeout);
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(timeout);
      if (expired) request.result.close();
      else resolve(request.result);
    };
  });

  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('credentials', mode);
      const request = operation(transaction.objectStore('credentials'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

const credentials: LoginStore = {
  read: () => useDatabase('readonly', (store) => store.get('github')),
  async write(record) {
    if (record) await useDatabase('readwrite', (store) => store.put(record, 'github'));
    else await useDatabase('readwrite', (store) => store.delete('github'));
  },
};

function binding(target: SavedGitHub) {
  return new TextEncoder().encode(JSON.stringify([target.repository, target.branch, target.login]));
}

export async function restoreGitHubLogin(target: SavedGitHub, storage = credentials) {
  if (!target.login) throw new Error('No saved login');
  const saved = await storage.read();
  if (!saved || saved.key.extractable || saved.key.algorithm.name !== 'AES-GCM') {
    throw new Error('Missing login key');
  }
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: saved.iv, additionalData: binding(target) }, saved.key, saved.ciphertext);
  const token = new TextDecoder().decode(bytes);
  if (!githubTokenKind(token)) throw new Error('Invalid saved login');
  return token;
}

export async function rememberGitHubLogin(target: GitHubTarget, token: string, storage = credentials) {
  if (!githubTokenKind(token)) throw new Error('Invalid token');
  const login = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
  const bookmark = { repository: target.repository, branch: target.branch, login };
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: binding(bookmark) }, key, new TextEncoder().encode(token));
  await storage.write({ key, iv, ciphertext });
  // Some WebViews expose IndexedDB but cannot round-trip a CryptoKey.
  if (await restoreGitHubLogin(bookmark, storage) !== token) throw new Error('Login storage failed');
  return bookmark;
}

export function forgetGitHubLogin(storage = credentials) {
  return storage.write(undefined);
}
