import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrompt } from '../dist/io.js';
import { SessionLogger } from '../dist/sessionLogger.js';

function withScriptedAnswers(answers) {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(answers);
}

async function readJsonl(path) {
  const content = await readFile(path, 'utf8');
  return content.trim().split('\n').map((line) => JSON.parse(line));
}

test('session logger writes one jsonl file per session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-log-'));
  const logger = new SessionLogger({ directory: dir, sessionId: 'session-1', now: () => '2026-05-27T10:00:00.000Z' });

  await logger.log('session_start', { provider: 'mock', command: 'ideate' });
  await logger.log('product_description_saved', { path: 'docs/product-description.md' });

  const events = await readJsonl(logger.filePath);
  assert.equal(logger.filePath, join(dir, '2026-05-27T10-00-00-000Z-session-1.jsonl'));
  assert.equal(events.length, 2);
  assert.equal(events[0].sessionId, 'session-1');
  assert.equal(events[0].type, 'session_start');
  assert.deepEqual(events[0].data, { provider: 'mock', command: 'ideate' });
  assert.equal(events[1].type, 'product_description_saved');
});

test('prompt logs full user question and answer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-log-'));
  const logger = new SessionLogger({ directory: dir, sessionId: 'session-2', now: () => '2026-05-27T10:00:00.000Z' });
  withScriptedAnswers(['A founder writes a rough idea.']);

  const prompt = createPrompt({ logger });
  const answer = await prompt.ask('Got a new idea?');
  prompt.close();
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.equal(answer, 'A founder writes a rough idea.');
  const events = await readJsonl(logger.filePath);
  assert.equal(events[0].type, 'user_answer');
  assert.deepEqual(events[0].data, {
    question: 'Got a new idea?',
    answer: 'A founder writes a rough idea.',
  });
});
