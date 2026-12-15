import { getTextWidth } from '@evenrealities/pretext';

const graphemes = new Intl.Segmenter('ru', { granularity: 'grapheme' });
const readerWidth = 500;
const linesPerPage = 5;

export function fitLabel(label: string, width: number): string {
  if (getTextWidth(label) <= width) return label;
  let head = '';
  for (const { segment } of graphemes.segment(label)) {
    if (getTextWidth(head + segment + '…') > width) break;
    head += segment;
  }
  return head.trimEnd() + '…';
}

export function paginateReader(text: string): string[] {
  const pages: string[] = [];
  let lines: string[] = [];
  const publishLine = (line: string) => {
    if (line || lines.length) lines.push(line);
    if (lines.length < linesPerPage) return;
    pages.push(lines.join('\n').trimEnd());
    lines = [];
  };
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const part of paragraph.match(/\s+|\S+/gu) ?? []) {
      const token = part.replace(/\s/gu, ' ');
      if (getTextWidth(line + token) <= readerWidth) {
        line += token;
        continue;
      }
      if (line.trimEnd()) publishLine(line.trimEnd());
      line = '';
      for (const { segment } of graphemes.segment(token.trimStart())) {
        if (line && getTextWidth(line + segment) > readerWidth) {
          publishLine(line);
          line = '';
        }
        line += segment;
      }
    }
    publishLine(line.trimEnd());
  }
  if (lines.some(Boolean)) pages.push(lines.join('\n').trimEnd());
  return pages.length ? pages : ['В этой заметке пока нет текста.'];
}
