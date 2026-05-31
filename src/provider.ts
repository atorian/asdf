import type { LlmClient } from './types.js';
import { SmallContextMockLlm } from './mockLlm.js';
import { OpenRouterLlm, openRouterConfigFromEnv } from './openRouterLlm.js';
import type { SessionLoggerLike } from './sessionLogger.js';
import { TokenUsageTracker } from './tokenUsage.js';

type CreateLlmOptions = {
  logger?: SessionLoggerLike;
  usageTracker?: TokenUsageTracker;
};

export function createLlmFromEnv(env: NodeJS.ProcessEnv = process.env, options: CreateLlmOptions = {}): LlmClient {
  const provider = env.ASDF_LLM ?? 'mock';

  if (provider === 'mock') return new SmallContextMockLlm();
  if (provider === 'openrouter') {
    return new OpenRouterLlm({
      ...openRouterConfigFromEnv(env),
      logger: options.logger,
      usageTracker: options.usageTracker,
    });
  }

  throw new Error(`Unsupported ASDF_LLM provider: ${provider}`);
}
