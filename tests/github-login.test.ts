import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  forgetGitHubLogin, readBookmark, rememberGitHubLogin, restoreGitHubLogin, type LoginStore,
} from '../apps/even-app/src/github-login.ts';

const target = { repository: 'sample/notes', branch: 'notes/день' };
const fine = 'github_pat_' + randomBytes(36).toString('hex');
const classic = 'ghp_' + randomBytes(18).toString('hex');

function memoryStore(): LoginStore {
  let slot: Awaited<ReturnType<LoginStore['read']>>;
  return {
    async read() { return structuredClone(slot); },
    async write(record) { slot = structuredClone(record); },
  };
}

test('existing last-repo settings never silently activate auto sign-in', async () => {
  const saved = readBookmark(JSON.stringify({ ...target, writable: true, token: classic }));
  assert.deepEqual(saved, target);
  assert.equal(readBookmark('not JSON'), undefined);
  assert.equal(readBookmark(JSON.stringify({ ...target, branch: fine })), undefined);
  await assert.rejects(restoreGitHubLogin(target, memoryStore()));
});

test('both PAT types survive a structured clone without a token in the bookmark or an exportable key', async () => {
  const storage = memoryStore();
  for (const token of [classic, fine]) {
    const saved = await rememberGitHubLogin(target, token, storage);
    const raw = JSON.stringify(saved);
    assert.ok(!raw.includes(token));
    const box = (await storage.read())!;
    assert.equal(box.key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey('raw', box.key));
    assert.ok(!new TextDecoder().decode(box.ciphertext).includes(token));
    assert.ok(await restoreGitHubLogin(readBookmark(raw)!, storage) === token);
    await forgetGitHubLogin(storage);
    assert.equal(await storage.read(), undefined);
    await assert.rejects(restoreGitHubLogin(saved, storage));
  }
});

test('a saved login is bound to the exact repo, branch and settings record, and rejects tampering', async () => {
  const storage = memoryStore();
  const saved = await rememberGitHubLogin(target, fine, storage);
  for (const change of [{ branch: 'main' }, { repository: 'different/repo' }, { login: '0'.repeat(32) }]) {
    await assert.rejects(restoreGitHubLogin({ ...saved, ...change }, storage));
  }
  const record = (await storage.read())!;
  new Uint8Array(record.ciphertext)[0] ^= 1;
  await storage.write(record);
  await assert.rejects(restoreGitHubLogin(saved, storage));
});

test('replacing the saved login invalidates the old bookmark', async () => {
  const storage = memoryStore();
  const first = await rememberGitHubLogin(target, classic, storage);
  const second = await rememberGitHubLogin(target, fine, storage);
  assert.notEqual(first.login, second.login);
  await assert.rejects(restoreGitHubLogin(first, storage));
  assert.ok(await restoreGitHubLogin(second, storage) === fine);
});

test('storage failure cannot result in a successful save', async () => {
  const storage: LoginStore = { async read() { return undefined; }, async write() {} };
  await assert.rejects(rememberGitHubLogin(target, classic, storage));
  await assert.rejects(rememberGitHubLogin(target, 'invalid', storage));
});
