import test from 'node:test';
import assert from 'node:assert/strict';
import { formatProgressLabel, formatUsageStatus } from '../dist/tuiState.js';

test('progress label shows answered questions out of the current round', () => {
  assert.equal(formatProgressLabel({ answered: 3, total: 5 }), '3/5 answered');
});

test('usage status includes model usage and log path', () => {
  assert.equal(
    formatUsageStatus({
      provider: 'openrouter',
      model: 'openai/gpt-4o-mini',
      promptTokens: 120,
      completionTokens: 30,
      totalTokens: 150,
      logPath: 'docs/sessions/session.jsonl',
    }),
    'model openrouter/openai/gpt-4o-mini | tokens in 120 out 30 total 150 | log docs/sessions/session.jsonl',
  );
});
