import type { TokenUsage } from './tokenUsage.js';

export type ProgressState = {
  answered: number;
  total: number;
};

export type UsageStatusState = TokenUsage & {
  provider: string;
  model: string;
  logPath: string;
};

export function formatProgressLabel(progress: ProgressState): string {
  return `${progress.answered}/${progress.total} answered`;
}

export function formatProgressBar(progress: ProgressState, width = 24): string {
  if (progress.total <= 0) return `[${'-'.repeat(width)}]`;

  const filled = Math.max(0, Math.min(width, Math.round((progress.answered / progress.total) * width)));
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
}

export function formatElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes.toString().padStart(2, '0')}:${rest.toString().padStart(2, '0')}`;
}

export function formatUsageStatus(status: UsageStatusState): string {
  return [
    `model ${status.provider}/${status.model}`,
    `tokens in ${status.promptTokens} out ${status.completionTokens} total ${status.totalTokens}`,
    `log ${status.logPath}`,
  ].join(' | ');
}
