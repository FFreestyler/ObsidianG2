import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { connectGitHub } from '../apps/even-app/src/github.ts';
import { folderNames, parsePreferences, visiblePages } from '../apps/even-app/src/model.ts';
import { bridgeUrl, vaultClient, VaultRequestError } from '../apps/even-app/src/vault-client.ts';

const signal = new AbortController().signal;
const token = 'github_pat_' + randomBytes(32).toString('hex');
const classic = 'ghp_' + randomBytes(18).toString('hex');
const taskFile = 'Планы/День #1 %.md';
const original = '\uFEFF# День 🙂\r\n\r\n- [ ] Повтор\r\n  - [X] Повтор\r\n- [-] Пропустить\r\n\r\n~~~md\r\n- [ ] Код\r\n~~~\r\n';
const sha = (text: string) => createHash('sha1').update(text).digest('hex');
const key = '2026-12-15-1234567890abcdef1234';
const reply = (value: unknown, status = 200) => Response.json(value, { status });

function fixture(t: TestContext, expectedToken = token, repository = 'test/vault') {
  const files = new Map([
    [taskFile, original], ['Личная.md', 'Обычная заметка'], ['one/two/note.md', 'Ещё'],
    ['.obsidian/private.md', ''], ['notes/.meta/n.md', ''], ['.git/secret.md', ''], ['file.txt', ''],
    ['../escape.md', ''], ['a/../b.md', ''], ['a//b.md', ''], ['large.md', 'x'.repeat(262145)],
  ]);
  const requests: string[] = [];
  const writes: string[] = [];
  const options = { truncated: false, conflict: false, lost: false };
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://api.github.com');
    assert.ok(!input.includes(expectedToken));
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.ok(new Headers(init.headers).get('Authorization') === 'Bearer ' + expectedToken);
    const base = '/repos/' + repository;
    assert.ok(url.pathname.startsWith(base));
    const path = url.pathname.slice(base.length);
    requests.push(path);
    if (!path) return reply({ default_branch: 'plan/day' });
    if (path === '/git/trees/plan%2Fday') {
      assert.equal(url.searchParams.get('recursive'), '1');
      return reply({ truncated: options.truncated, tree: [
        ...Array.from(files, ([name, text]) => ({
          path: name, type: 'blob', mode: '100644', sha: sha(text), size: Buffer.byteLength(text),
        })),
        { path: 'link.md', mode: '120000', type: 'blob', sha: sha(''), size: 12 },
        { path: 'submodule.md', mode: '160000', type: 'commit', sha: sha(''), size: 30 },
      ] });
    }
    assert.ok(path.startsWith('/contents/'));
    const name = decodeURIComponent(path.slice('/contents/'.length));
    const text = files.get(name);
    if (init.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.branch, 'plan/day');
      assert.ok(!body.message.includes('Повтор'));
      if (options.conflict) return reply({}, 409);
      if (text !== undefined && body.sha !== sha(text)) return reply({}, 422);
      if (text === undefined) assert.equal(body.sha, undefined);
      const markdown = Buffer.from(body.content, 'base64').toString('utf8');
      files.set(name, markdown);
      writes.push(name);
      if (options.lost) throw new Error('dropped response');
      return reply({ content: { path: name, sha: sha(markdown) } }, text === undefined ? 201 : 200);
    }
    assert.equal(init.method, 'GET');
    assert.equal(url.searchParams.get('ref'), 'plan/day');
    if (text === undefined) return reply({}, 404);
    return reply({ type: 'file', path: name, encoding: 'base64', sha: sha(text),
      size: Buffer.byteLength(text), content: Buffer.from(text).toString('base64').replace(/.{16}/gu, '$&\n') });
  });
  return { files, requests, writes, options };
}

test('GitHub indexes regular Markdown, uses the default branch and reads UTF-8 only on demand', async (t) => {
  const { requests } = fixture(t);
  const source = await connectGitHub('https://github.com/test/vault.git', '', token, signal);
  const pages = await source.pages(signal);
  assert.equal(source.branch, 'plan/day');
  assert.equal(source.repository, 'test/vault');
  assert.equal(source.setTask, undefined);
  assert.equal(source.createNote, undefined);
  assert.equal(source.append, undefined);
  assert.equal(pages.length, 3);
  assert.deepEqual(folderNames(pages).sort(), ['/', 'one/two', 'Планы']);
  const settings = parsePreferences('', pages, false, true);
  assert.deepEqual(visiblePages(pages, settings), []);
  assert.equal(visiblePages(pages, { ...settings, folders: ['/'] })[0].title, 'Личная');
  for (const id of ['../escape.md', '.obsidian/private.md', 'link.md', 'large.md', 'submodule.md']) {
    await assert.rejects(source.page(id, signal), { status: 404 });
  }
  assert.deepEqual(requests, ['', '/git/trees/plan%2Fday']);
  const note = await source.page(taskFile, signal);
  assert.match(note.text, /^День 🙂/u);
  assert.deepEqual(note.progress, { completed: 1, total: 2 });
  assert.equal(note.revision, sha(original));
  assert.equal(requests.at(-1), '/contents/' + taskFile.split('/').map(encodeURIComponent).join('/'));
});

test('classic works with another owner and only writes on explicit opt-in', async (t) => {
  const repo = 'other-owner/shared-vault';
  const { writes } = fixture(t, classic, repo);
  const source = await connectGitHub('https://github.com/' + repo, '', classic, signal);
  assert.equal(source.repository, repo);
  await source.pages(signal);
  const note = await source.page(taskFile, signal);
  assert.equal(note.progress.completed, 1);
  assert.equal(source.setTask, undefined);
  assert.equal(source.createNote, undefined);
  assert.deepEqual(writes, []);

  const writer = await connectGitHub(repo, 'plan/day', classic, signal, true);
  await writer.pages(signal);
  const updated = await writer.setTask!(note, 0, true, signal);
  assert.equal(updated.progress.completed, 2);
  assert.deepEqual(writes, [taskFile]);
});

test('both GitHub token types are kept out of repository URLs, branch names and Bridge requests', async (t) => {
  const { requests } = fixture(t);
  for (const secret of [token, classic]) {
    await assert.rejects(connectGitHub('test/' + secret, '', secret, signal), /поле «Токен GitHub»/u);
    await assert.rejects(connectGitHub('test/vault', 'notes/' + secret, secret, signal), /поле «Токен GitHub»/u);
    assert.throws(() => vaultClient('https://vault.example.com', secret), /подключение GitHub/u);
    assert.throws(() => bridgeUrl('https://vault.example.com/' + secret), VaultRequestError);
  }
  for (const invalid of ['ghp_short', 'gho_' + classic.slice(4), classic + '!', classic + '\\n', 'ghp_' + 'a'.repeat(253)]) {
    await assert.rejects(connectGitHub('test/vault', '', invalid, signal), /classic/u);
  }
  assert.deepEqual(requests, []);
});

test('classic access denied gives permission guidance without exposing credentials', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => reply({ message: classic }, 403));
  const source = await connectGitHub('other-owner/notes', 'main', classic, signal);
  await assert.rejects(source.pages(signal), (error) =>
    error instanceof VaultRequestError && error.status === 403 && error.message.includes('SSO') &&
    !error.message.includes(classic));
});

test('GitHub rejects invalid inputs before fetch and refuses a partial tree', async (t) => {
  const { requests, options } = fixture(t);
  for (const name of ['test/..', 'test/x?ref=a', 'test/vault/path', '//example.org/x', 'https://github.com.evil.test/x']) {
    await assert.rejects(connectGitHub(name, 'main', token, signal), VaultRequestError);
  }
  await assert.rejects(connectGitHub('test/vault', '../main', token, signal), VaultRequestError);
  await assert.rejects(connectGitHub('test/vault', 'main', 'bad', signal), VaultRequestError);
  assert.equal(requests.length, 0);
  options.truncated = true;
  const source = await connectGitHub('test/vault', 'plan/day', token, signal);
  await assert.rejects(source.pages(signal), /неполный/u);
});

test('GitHub changes exactly one GFM task with the expected SHA, no blind retries', async (t) => {
  const { files, writes, options } = fixture(t);
  const source = await connectGitHub('test/vault', 'plan/day', token, signal, true);
  await source.pages(signal);
  const before = await source.page(taskFile, signal);
  const after = await source.setTask!(before, 1, false, signal);
  assert.equal(files.get(taskFile), original.replace('[X]', '[ ]'));
  assert.equal(after.progress.completed, 0);
  await source.setTask!(after, 1, false, signal);
  await assert.rejects(source.setTask!(before, 1, false, signal), { status: 409 });
  assert.deepEqual(writes, [taskFile]);
  options.conflict = true;
  await assert.rejects(source.setTask!(after, 0, true, signal), { status: 409 });
  options.conflict = false;
  files.set(taskFile, '- [ ] Изменено на телефоне');
  await assert.rejects(source.setTask!(after, 0, true, signal), { status: 409 });
  assert.equal(files.get(taskFile), '- [ ] Изменено на телефоне');
  assert.equal(writes.length, 1);
});

test('quick input appends to the open file with its SHA, preserving BOM and line endings', async (t) => {
  const { files, writes, options } = fixture(t);
  const source = await connectGitHub('test/vault', 'plan/day', token, signal);
  await source.pages(signal);
  const before = await source.page(taskFile, signal);
  source.setWriting(true);
  await assert.rejects(source.append!(before, ' ', 'task', signal));
  options.lost = true;
  await assert.rejects(source.append!(before, 'Новая\nзадача', 'task', signal), /не подтвердил/u);
  options.lost = false;
  await assert.rejects(source.append!(before, 'Другой текст', 'text', signal), { status: 409 });
  const result = await source.append!(before, 'Новая\nзадача', 'task', signal);
  const updated = original + '\r\n- [ ] Новая задача\r\n';
  assert.equal(files.get(taskFile), updated);
  assert.equal(result.progress.total, before.progress.total + 1);
  assert.equal(result.revision, sha(updated));
  assert.deepEqual(writes, [taskFile]);
  await source.append!(result, 'Строка 1\nСтрока 2', 'text', signal);
  assert.equal(files.get(taskFile), updated + '\r\nСтрока 1\r\nСтрока 2\r\n');
  source.setWriting(false);
  assert.equal(source.append, undefined);
});

test('quick input refuses stale pages, concurrent changes and oversized writes', async (t) => {
  const { files, writes, options } = fixture(t);
  const source = await connectGitHub('test/vault', 'plan/day', token, signal, true);
  await source.pages(signal);
  const note = await source.page('Личная.md', signal);
  await assert.rejects(source.append!(note, 'x'.repeat(262144), 'text', signal), /256/u);
  options.conflict = true;
  await assert.rejects(source.append!(note, 'Текст', 'text', signal), { status: 409 });
  options.conflict = false;
  files.set(note.id, 'Изменено вручную');
  await assert.rejects(source.append!(note, 'Текст', 'text', signal), { status: 409 });
  assert.equal(files.get(note.id), 'Изменено вручную');
  assert.deepEqual(writes, []);
});

test('GitHub creates a new note only in known folders, recovers a lost reply without overwriting', async (t) => {
  const { files, writes, options } = fixture(t);
  const source = await connectGitHub('test/vault', 'plan/day', token, signal, true);
  await source.pages(signal);
  const create = source.createNote!;
  await assert.rejects(create('..', 'текст', key, signal));
  await assert.rejects(create('Планы', ' ', key, signal));
  await assert.rejects(create('Планы', 'текст', '../bad', signal));
  options.lost = true;
  await assert.rejects(create('Планы', 'Новая идея', key, signal), /не подтвердил/u);
  options.lost = false;
  const page = await create('Планы', 'Новая идея', key, signal);
  assert.equal(page.relativePath, 'Планы/G2-' + key + '.md');
  await assert.rejects(create('Планы', 'Другой текст', key, signal), { status: 422 });
  assert.equal(files.get(page.relativePath), 'Новая идея\n');
  assert.equal((await source.page(page.id, signal)).text, 'Новая идея');
  assert.deepEqual(writes, [page.relativePath]);
});

test('GitHub errors never include remote messages or the token', async (t) => {
  for (const code of [401, 403, 404, 429, 500]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => reply({ message: token }, code));
    const source = await connectGitHub('test/vault', 'main', token, signal);
    await assert.rejects(source.pages(signal), (error) =>
      error instanceof VaultRequestError && error.status === code && !error.message.includes(token));
    mock.mock.restore();
  }
});
