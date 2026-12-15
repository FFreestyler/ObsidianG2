import { createHash } from 'node:crypto';
import { readMarkdown } from '../../../packages/shared/markdown.ts';

export function parseMarkdown(markdown: string, pageId: string, revision: string) {
  const page = readMarkdown(markdown);
  return {
    ...page,
    tasks: page.tasks.map((task) => ({
      ...task,
      id: createHash('sha256').update(`${pageId}:${revision}:${task.markerOffset}`).digest('base64url'),
    })),
  };
}
