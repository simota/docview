export type FileTypeName =
  | 'markdown' | 'html' | 'mermaid' | 'data' | 'csv' | 'jsonl' | 'config'
  | 'log' | 'cron' | 'image' | 'video' | 'office' | 'pdf';
export declare const EXTENSIONS_BY_TYPE: Readonly<Record<FileTypeName, readonly string[]>>;
export declare const CRON_FILENAMES: readonly string[];
export declare const BINARY_TYPES: readonly FileTypeName[];
export declare const SUPPORTED_EXTENSIONS: readonly string[];
