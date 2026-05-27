declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>;
  export function writeFile(path: string, data: string, encoding: 'utf8'): Promise<void>;
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
}

declare module 'node:path' {
  export function dirname(path: string): string;
  export function resolve(...paths: string[]): string;
}

declare module 'node:readline/promises' {
  export interface Interface {
    question(query: string): Promise<string>;
    close(): void;
  }

  export function createInterface(options: {
    input: unknown;
    output: unknown;
  }): Interface;
}

declare module 'node:process' {
  export const stdin: unknown;
  export const stdout: unknown;
  export const env: Record<string, string | undefined>;
}

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  exitCode: number;
};
