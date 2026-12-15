import type { Nodes, Root } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import type { VaultTask } from './api.ts';

type ParsedTask = Omit<VaultTask, 'id'>;

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter);

function readable(node: Nodes): string {
  switch (node.type) {
    case 'yaml':
    case 'definition': return '';
    case 'text':
    case 'inlineCode': return node.value;
    case 'break': return '\n';
    case 'code': return `[Блок кода${node.lang ? ` · ${node.lang}` : ''}]`;
    case 'html': return '[HTML]';
    case 'image':
    case 'imageReference': return `[Изображение${node.alt ? ` · ${node.alt}` : ''}]`;
    case 'table': return '[Таблица]';
    case 'thematicBreak': return '';
    case 'list': return node.children.map((item, index) => {
      const marker = typeof item.checked === 'boolean' ? (item.checked ? '[x]' : '[ ]')
        : node.ordered ? `${(node.start ?? 1) + index}.` : '–';
      return `${marker} ${readable(item).replaceAll('\n', '\n  ')}`;
    }).join('\n');
    case 'root': return node.children.map(readable).filter(Boolean).join('\n\n');
    case 'blockquote':
    case 'listItem': return node.children.map(readable).filter(Boolean).join('\n');
    default: return 'children' in node ? node.children.map(readable).join('') : '';
  }
}

function collectTasks(node: Nodes, markdown: string, tasks: ParsedTask[], bomLength: number, depth = -1): void {
  if (node.type === 'list') depth += 1;
  if (node.type === 'listItem' && typeof node.checked === 'boolean') {
    const paragraph = node.children[0];
    const start = node.position?.start.offset;
    if (start !== undefined && paragraph?.type === 'paragraph') {
      const offset = start + bomLength;
      const marker = /^(?:[-+*]|\d{1,9}[.)])[ \t]+\[[ xX]\]/u.exec(markdown.slice(offset));
      if (marker) {
        const markerOffset = offset + marker[0].length - 2;
        tasks.push({ text: readable(paragraph).trim(), checked: node.checked, depth, markerOffset });
      }
    }
  }
  if ('children' in node) {
    for (const child of node.children) collectTasks(child, markdown, tasks, bomLength, depth);
  }
}

export function readMarkdown(markdown: string) {
  const tree: Root = parser.parse(markdown);
  const tasks: ParsedTask[] = [];
  collectTasks(tree, markdown, tasks, markdown.startsWith('\uFEFF') ? 1 : 0);
  return {
    text: readable(tree).trim(),
    tasks,
    progress: { completed: tasks.filter((task) => task.checked).length, total: tasks.length },
  };
}
