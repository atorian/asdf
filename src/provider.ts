import type { LlmClient } from './types.js';
import { SmallContextMockLlm } from './mockLlm.js';
import { OpenRouterLlm, openRouterConfigFromEnv } from './openRouterLlm.js';
import type { SessionLoggerLike } from './sessionLogger.js';

export function createLlmFromEnv(env: NodeJS.ProcessEnv = process.env, logger?: SessionLoggerLike): LlmClient {
  const provider = env.ASDF_LLM ?? 'mock';

  if (provider === 'mock') return new SmallContextMockLlm();
  if (provider === 'openrouter') return new OpenRouterLlm({ ...openRouterConfigFromEnv(env), logger });

  throw new Error(`Unsupported ASDF_LLM provider: ${provider}`);
}
