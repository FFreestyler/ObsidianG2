import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseMarkdown } from '../apps/vault-bridge/src/markdown.ts';
import { createServer } from '../apps/vault-bridge/src/server.ts';
import { allowedFolders, MAX_PAGE_BYTES } from '../apps/vault-bridge/src/vault.ts';
import type { PageSummary, VaultPage } from '../packages/shared/api.ts';

const token = 'fixture-browser-bridge-test-token-123456';
const headers = { authorization: `Bearer ${token}` };
const origin = 'http://127.0.0.1:5173';
const pageId = (relativePath: string) => createHash('sha256').update(relativePath).digest('base64url');

test('fixture API authenticates, applies CORS and returns real Markdown with a revision', async (t) => {
  const server = await createServer({ vaultPath: 'tests/fixtures/vault', folders: allowedFolders('Daily Notes,Plans'),
    token, tokenExpiresAt: Date.now() + 60_000, origins: [origin] });
  t.after(() => server.close());

  const health = await server.inject('/health');
  assert.deepEqual(health.json(), { status: 'ok' });
  assert.equal((await server.inject('/pages')).statusCode, 401);
  assert.equal((await server.inject({ url: '/pages', headers: { authorization: 'Bearer invalid' } })).statusCode, 401);
  const preflight = await server.inject({ method: 'OPTIONS', url: '/pages',
    headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'Authorization' } });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], origin);
  assert.equal(preflight.headers['access-control-allow-headers'], 'Authorization');

  const list = await server.inject({ url: '/pages', headers: { ...headers, origin } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers['cache-control'], 'no-store');
  const pages = list.json<{ pages: PageSummary[] }>().pages;
  assert.deepEqual(pages.map((page) => page.relativePath), [
    'Daily Notes/2026-12-12.md', 'Plans/Идеи проектов.md', 'Plans/Неделя.md',
  ]);
  const disallowed = await server.inject({ url: '/pages', headers: { ...headers, origin: 'https://other.invalid' } });
  assert.equal(disallowed.headers['access-control-allow-origin'], undefined);

  const note = (await server.inject({ url: `/pages/${pages[0].id}`, headers })).json<VaultPage>();
  assert.match(note.markdown, /^---/u);
  assert.match(note.text, /^Планы на день/u);
  assert.match(note.text, /Проверить API/u);
  assert.match(note.revision, /^sha256:[0-9a-f]{64}$/u);
  assert.deepEqual(note.progress, { completed: 2, total: 5 });
  assert.equal(note.markdown[note.tasks[0].markerOffset], ' ');
  assert.equal(note.markdown[note.tasks.at(-1)!.markerOffset], 'X');
  const week = (await server.inject({ url: `/pages/${pages[2].id}`, headers })).json<VaultPage>();
  assert.deepEqual(week.tasks.map((task) => task.depth), [0, 0, 1, 1, 0]);

  for (const id of [pageId('Private/Скрытая страница.md'), '..%2FPrivate%2Fsecret.md', '%252e%252e%252fsecret.md']) {
    assert.equal((await server.inject({ url: `/pages/${id}`, headers })).statusCode, 404);
  }
  assert.equal((await server.inject({ method: 'PATCH', url: '/tasks/test', headers })).statusCode, 404);
});

test('expired token is rejected even when its value matches', async (t) => {
  const server = await createServer({ vaultPath: 'tests/fixtures/vault', folders: allowedFolders('Plans'),
    token, tokenExpiresAt: Date.now() - 1, origins: [] });
  t.after(() => server.close());
  assert.equal((await server.inject({ url: '/pages', headers })).statusCode, 401);
});

test('index skips hidden files, oversized files and junctions outside the allowlist and sees edits', async (t) => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'obsidian-g2-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const vaultPath = path.join(workspace, 'vault');
  const notes = path.join(vaultPath, 'Plans');
  const outside = path.join(workspace, 'outside');
  await Promise.all([mkdir(notes, { recursive: true }), mkdir(outside)]);
  await Promise.all([
    writeFile(path.join(notes, 'Empty.md'), ''),
    writeFile(path.join(notes, '.hidden.md'), 'hidden'),
    writeFile(path.join(notes, 'Big.md'), Buffer.alloc(MAX_PAGE_BYTES + 1)),
    writeFile(path.join(outside, 'Secret.md'), 'secret'),
    symlink(outside, path.join(notes, 'Junction'), 'junction'),
  ]);
  const server = await createServer({ vaultPath, folders: allowedFolders('Plans,Plans/Junction'),
    token, tokenExpiresAt: Date.now() + 60_000, origins: [] });
  t.after(() => server.close());
  const list = (await server.inject({ url: '/pages', headers })).json<{ pages: PageSummary[] }>();
  assert.deepEqual(list.pages.map((page) => page.title), ['Empty']);
  assert.equal((await server.inject({ url: `/pages/${pageId('Plans/Junction/Secret.md')}`, headers })).statusCode, 404);
  const url = `/pages/${list.pages[0].id}`;
  const before = (await server.inject({ url, headers })).json<VaultPage>();
  assert.equal(before.text, '');
  await writeFile(path.join(notes, 'Empty.md'), 'New text');
  const after = (await server.inject({ url, headers })).json<VaultPage>();
  assert.equal(after.text, 'New text');
  assert.notEqual(after.revision, before.revision);
  for (const folder of ['../Plans', '/Plans', 'C:\\Plans', '.obsidian', 'Plans/..']) {
    assert.throws(() => allowedFolders(folder));
  }
});

test('parser tracks real markers across BOM, CRLF, Unicode and repeated task text', () => {
  const markdown = '\uFEFF# Тест 🙂\r\n\r\n1. [ ] Same\r\n   + [X] Same\r\n2. [x] Same\r\n3. [-] Other\r\n\r\n```md\r\n- [ ] Code\r\n```';
  const result = parseMarkdown(markdown, 'page', 'revision');
  assert.deepEqual(result.progress, { completed: 2, total: 3 });
  assert.deepEqual(result.tasks.map((task) => task.depth), [0, 1, 0]);
  assert.deepEqual(result.tasks.map((task) => markdown[task.markerOffset]), [' ', 'X', 'x']);
  assert.deepEqual(result.tasks.map((task) => task.text), ['Same', 'Same', 'Same']);
  assert.equal(new Set(result.tasks.map((task) => task.id)).size, 3);
  assert.match(result.text, /\[Блок кода · md\]/u);
  assert.doesNotMatch(result.text, /Code/u);
});
