import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getTextWidth } from '@evenrealities/pretext';
import { fitLabel, paginateReader } from '../apps/even-app/src/reader.ts';

test('paginate keeps each page readable and preserves extended graphemes', () => {
  const cluster = 'е\u0308👩‍💻';
  const original = cluster.repeat(450);
  const pages = paginateReader(original);
  assert.ok(pages.length > 1);
  assert.equal(pages.join('\n').replaceAll('\n', ''), original);
  const boundaries = new Set([...new Intl.Segmenter('ru').segment(original)].map(({ index }) => index));
  boundaries.add(original.length);
  let end = 0;
  for (const page of pages) {
    const lines = page.split('\n');
    assert.ok(lines.length <= 5);
    for (const line of lines) {
      assert.ok(getTextWidth(line) <= 500);
      end += line.length;
      assert.ok(boundaries.has(end));
    }
  }
  const label = fitLabel(original, 100);
  assert.ok(label.endsWith('…'));
  assert.ok(boundaries.has(label.length - 1));
  assert.ok(getTextWidth(label) <= 100);
  assert.deepEqual(paginateReader(''), ['В этой заметке пока нет текста.']);
});
