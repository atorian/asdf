import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenRouterLlm } from '../dist/openRouterLlm.js';
import { createLlmFromEnv } from '../dist/provider.js';
import { SessionLogger } from '../dist/sessionLogger.js';
import { TokenUsageTracker } from '../dist/tokenUsage.js';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function createFakeFetch(handler) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = JSON.parse(init.body);
    const request = { url, method: init.method, headers, body };
    requests.push(request);
    const payload = await handler({ request, requests });
    return new Response(JSON.stringify(payload.body), {
      status: payload.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  return { fetchImpl, requests };
}

async function readJsonl(path) {
  const content = await readFile(path, 'utf8');
  return content.trim().split('\n').map((line) => JSON.parse(line));
}

test('openrouter client requests structured discovery round and records token usage', async () => {
  const usageLines = [];
  const tracker = new TokenUsageTracker((line) => usageLines.push(line));
  const logDir = await mkdtemp(join(tmpdir(), 'asdf-log-'));
  const logger = new SessionLogger({ directory: logDir, sessionId: 'openrouter-1', now: () => '2026-05-27T10:00:00.000Z' });
  const structuredRound = {
    done: false,
    questions: [
      {
        id: 'output-artifact',
        text: 'What artifact should the session produce first?',
        rationale: 'This determines the document structure.',
        choices: ['Product description', 'Decision log', 'Risk map'],
        branch: 'output artifact',
        dependsOn: [],
      },
    ],
  };
  const { fetchImpl } = createFakeFetch(async ({ request }) => {
    assert.equal(request.url, 'http://openrouter.test/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer test-key');
    assert.equal(request.body.model, 'test/model');
    assert.equal(request.body.response_format.type, 'json_schema');
    assert.equal(request.body.response_format.json_schema.name, 'discovery_round');
    return {
      body: {
        choices: [{ message: { content: JSON.stringify(structuredRound) } }],
        usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
      },
    };
  });

  const llm = new OpenRouterLlm({
    apiKey: 'test-key',
    model: 'test/model',
    baseUrl: 'http://openrouter.test',
    usageTracker: tracker,
    logger,
    fetchImpl,
  });

  const round = await llm.nextDiscoveryRound({
    ideaSummary: 'A product discovery CLI',
    interviewAnswers: [{ question: 'What is the rough idea?', answer: 'A product discovery CLI' }],
    discoveryAnswers: [],
    previousRounds: [],
  });

  assert.deepEqual(round, structuredRound);
  assert.deepEqual(tracker.snapshot(), { promptTokens: 12, completionTokens: 7, totalTokens: 19 });
  assert.equal(
    usageLines.at(-1),
    '[usage] nextDiscoveryRound: prompt=12 completion=7 total=19 | session prompt=12 completion=7 total=19',
  );

  const events = await readJsonl(logger.filePath);
  assert.equal(events[0].type, 'llm_request');
  assert.equal(events[0].data.label, 'nextDiscoveryRound');
  assert.equal(events[0].data.body.model, 'test/model');
  assert.match(events[0].data.body.messages[1].content, /product discovery CLI/i);
  assert.equal(events[1].type, 'llm_response');
  assert.deepEqual(events[1].data.usage, { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 });
  assert.deepEqual(events[1].data.body.choices[0].message, {
    content: JSON.stringify(structuredRound),
  });
});

test('openrouter client updates session token totals across calls', async () => {
  const tracker = new TokenUsageTracker(() => undefined);
  const { fetchImpl } = createFakeFetch(async ({ request }) => {
    const isReview = request.body.response_format?.json_schema?.name === 'review_gaps';
    return {
      body: {
        choices: [{
          message: {
            content: JSON.stringify(isReview ? { gaps: ['Missing concrete usage example.'] } : { done: true, questions: [] }),
          },
        }],
        usage: isReview
          ? { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }
          : { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      },
    };
  });

  const llm = new OpenRouterLlm({
    apiKey: 'test-key',
    model: 'test/model',
    baseUrl: 'http://openrouter.test',
    usageTracker: tracker,
    fetchImpl,
  });

  await llm.nextDiscoveryRound({ ideaSummary: 'Idea', interviewAnswers: [], discoveryAnswers: [], previousRounds: [] });
  const gaps = await llm.reviewDescription({ description: '# Product Description\n\nWeak idea.' });

  assert.deepEqual(gaps, ['Missing concrete usage example.']);
  assert.deepEqual(tracker.snapshot(), { promptTokens: 30, completionTokens: 7, totalTokens: 37 });
});

test('provider factory selects openrouter from dotenv-loaded environment', () => {
  const llm = createLlmFromEnv({
    ASDF_LLM: 'openrouter',
    OPENROUTER_API_KEY: 'sk-or-v1-test-key',
    OPENROUTER_MODEL: 'test/model',
    OPENROUTER_BASE_URL: 'http://localhost:9999',
  });

  assert.ok(llm instanceof OpenRouterLlm);
});

test('provider factory rejects malformed openrouter api keys before a request is sent', () => {
  assert.throws(
    () => createLlmFromEnv({
      ASDF_LLM: 'openrouter',
      OPENROUTER_API_KEY: 'ssk-or-v1-typo',
      OPENROUTER_MODEL: 'test/model',
    }),
    /OPENROUTER_API_KEY appears malformed/,
  );
});
