export interface Progress {
  completed: number;
  total: number;
}

export interface VaultTask {
  id: string;
  text: string;
  checked: boolean;
  depth: number;
  markerOffset: number;
}

export interface PageSummary {
  id: string;
  title: string;
  relativePath: string;
  updatedAt: string;
}

export interface VaultPage extends PageSummary {
  revision: string;
  markdown: string;
  text: string;
  progress: Progress;
  tasks: VaultTask[];
}
