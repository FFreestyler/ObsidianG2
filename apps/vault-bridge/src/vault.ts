import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { PageSummary, VaultPage } from '../../../packages/shared/api.ts';
import { parseMarkdown } from './markdown.ts';

export const MAX_PAGE_BYTES = 256 * 1024;
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 32;
const byTitle = new Intl.Collator('ru', { numeric: true });

export class VaultLimitError extends Error {}

function validPart(value: string) {
  return value.length > 0 && !value.startsWith('.') && !/[\\/:\u0000-\u001f]/u.test(value) &&
    !/[. ]$/u.test(value);
}

export function allowedFolders(value: string): string[][] {
  const folders = value.split(',').map((folder) => folder.trim().split('/'));
  if (!folders.every((folder) => folder.length <= MAX_DEPTH && folder.every(validPart))) {
    throw new Error('VAULT_ALLOWED_FOLDERS должен содержать относительные пути папок через запятую.');
  }
  return folders;
}

function missing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

export async function createVault(vaultPath: string, folders: string[][]) {
  const root = await realpath(vaultPath);
  if (!(await lstat(root)).isDirectory()) throw new Error('VAULT_PATH должен указывать на папку.');

  async function verified(parts: string[], kind: 'file' | 'dir') {
    const absolute = path.join(root, ...parts);
    try {
      const stat = await lstat(absolute);
      if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) return null;
      // Check every component of the canonical result, including parent junctions.
      if (await realpath(absolute) !== absolute) return null;
      return { absolute, stat };
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  async function index() {
    const pages = new Map<string, PageSummary>();
    const visited = new Set<string>();
    let entries = 0;

    async function walk(parts: string[]): Promise<void> {
      const dir = await verified(parts, 'dir');
      if (!dir || visited.has(dir.absolute)) return;
      visited.add(dir.absolute);
      let handle;
      try {
        handle = await opendir(dir.absolute);
      } catch (error) {
        if (missing(error)) return;
        throw error;
      }
      for await (const entry of handle) {
        if (++entries > MAX_ENTRIES) throw new VaultLimitError();
        if (!validPart(entry.name)) continue;
        const child = [...parts, entry.name];
        if (entry.isDirectory() && parts.length < MAX_DEPTH) await walk(child);
        if (!entry.isFile() || !/\.md$/iu.test(entry.name)) continue;
        const file = await verified(child, 'file');
        if (!file || file.stat.size > MAX_PAGE_BYTES) continue;
        const relativePath = child.join('/');
        const id = createHash('sha256').update(relativePath).digest('base64url');
        pages.set(id, {
          id, relativePath, title: entry.name.slice(0, -3), updatedAt: file.stat.mtime.toISOString(),
        });
      }
    }

    for (const parts of folders) await walk(parts);
    return pages;
  }

  return {
    async list() {
      return [...(await index()).values()].sort((a, b) => byTitle.compare(a.title, b.title) ||
        byTitle.compare(a.relativePath, b.relativePath) || (a.relativePath < b.relativePath ? -1 : 1));
    },
    async read(id: string): Promise<VaultPage | null> {
      const summary = (await index()).get(id);
      if (!summary) return null;
      const parts = summary.relativePath.split('/');
      const file = await verified(parts, 'file');
      if (!file) return null;
      try {
        const handle = await open(file.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const stat = await handle.stat();
          const current = await verified(parts, 'file');
          if (!current || !stat.isFile() || stat.dev !== current.stat.dev || stat.ino !== current.stat.ino ||
            stat.size > MAX_PAGE_BYTES) return null;
          const buffer = Buffer.alloc(MAX_PAGE_BYTES + 1);
          const { bytesRead } = await handle.read(buffer, { offset: 0, length: buffer.length, position: 0 });
          const after = await handle.stat();
          if (bytesRead > MAX_PAGE_BYTES || bytesRead !== stat.size || after.size !== stat.size ||
            after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) return null;
          const bytes = buffer.subarray(0, bytesRead);
          const markdown = bytes.toString('utf8');
          const revision = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
          return { ...summary, updatedAt: stat.mtime.toISOString(), revision, markdown,
            ...parseMarkdown(markdown, id, revision) };
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
  };
}
