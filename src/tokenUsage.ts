export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type TokenUsageListener = (usage: TokenUsage) => void;

type OpenRouterUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};

const EMPTY_USAGE: TokenUsage = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
};

export class TokenUsageTracker {
  private total: TokenUsage = { ...EMPTY_USAGE };
  private readonly listeners = new Set<TokenUsageListener>();

  constructor(private readonly report: (line: string) => void = console.log) {}

  record(label: string, usage?: OpenRouterUsage): void {
    if (!usage) return;

    const current = {
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      totalTokens: usage.total_tokens ?? 0,
    };

    this.total = {
      promptTokens: this.total.promptTokens + current.promptTokens,
      completionTokens: this.total.completionTokens + current.completionTokens,
      totalTokens: this.total.totalTokens + current.totalTokens,
    };

    this.report(
      `[usage] ${label}: prompt=${current.promptTokens} completion=${current.completionTokens} total=${current.totalTokens} | ` +
        `session prompt=${this.total.promptTokens} completion=${this.total.completionTokens} total=${this.total.totalTokens}`,
    );
    this.emit();
  }

  snapshot(): TokenUsage {
    return { ...this.total };
  }

  subscribe(listener: TokenUsageListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
