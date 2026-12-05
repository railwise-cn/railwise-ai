export type WriteMermaidPreviewRequest = { source: string; theme?: 'light' | 'dark' }

export type WriteMermaidPreviewResult =
  | { ok: true; svg: string; width: number; height: number }
  | { ok: false; message: string }
