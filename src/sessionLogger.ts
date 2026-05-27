import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type SessionLoggerOptions = {
  directory?: string;
  sessionId?: string;
  enabled?: boolean;
  now?: () => string;
};

export type SessionLoggerLike = {
  readonly sessionId: string;
  readonly filePath: string;
  log(type: string, data?: unknown): Promise<void>;
};

function defaultDirectory(): string {
  return process.env.ASDF_SESSION_LOG_DIR ?? 'docs/sessions';
}

function sanitizeTimestamp(value: string): string {
  return value.replace(/[:.]/g, '-');
}

function sanitizeSessionId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-');
}

export class SessionLogger implements SessionLoggerLike {
  readonly sessionId: string;
  readonly filePath: string;
  private readonly enabled: boolean;
  private readonly now: () => string;

  constructor(options: SessionLoggerOptions = {}) {
    this.enabled = options.enabled ?? process.env.ASDF_SESSION_LOG !== '0';
    this.sessionId = sanitizeSessionId(options.sessionId ?? randomUUID());
    this.now = options.now ?? (() => new Date().toISOString());

    const startedAt = sanitizeTimestamp(this.now());
    this.filePath = join(options.directory ?? defaultDirectory(), `${startedAt}-${this.sessionId}.jsonl`);
  }

  async log(type: string, data: unknown = {}): Promise<void> {
    if (!this.enabled) return;

    await mkdir(dirname(this.filePath), { recursive: true });
    const event = {
      timestamp: this.now(),
      sessionId: this.sessionId,
      type,
      data,
    };

    await appendFile(this.filePath, `${JSON.stringify(event)}\n`, 'utf8');
  }
}
