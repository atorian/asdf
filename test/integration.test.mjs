import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runIdeationFlow, runRefineFlow } from '../dist/flow.js';
import { SmallContextMockLlm } from '../dist/mockLlm.js';

function withScriptedAnswers(answers) {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(answers);
}

test('ideation flow writes product description with refined content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const output = join(dir, 'product-description.md');

  withScriptedAnswers([
    'A CLI that interviews founders and outputs product requirements.',
    'Solo indie hackers',
    'They forget to define scope and success metrics',
    'Interactive ideation plus requirement file export',
    '2 days timebox, local-only runtime',
    'Indie hackers with basic terminal experience',
    'At least 3 complete ideation sessions with no unanswered critical questions',
    'No implementation planning or code generation',
    'Persist markdown files on local disk'
  ]);

  await runIdeationFlow(new SmallContextMockLlm(), output);
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  const content = await readFile(output, 'utf8');
  assert.match(content, /# Product Description/);
  assert.match(content, /## Refinement Rounds/);
  assert.match(content, /out of scope/i);
  assert.match(content, /success/i);
});

test('refine flow reports gaps for weak descriptions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const input = join(dir, 'product-description.md');
  await writeFile(input, '# Product Description\n\nA tool idea without details.', 'utf8');

  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));

  try {
    await runRefineFlow(new SmallContextMockLlm(), input);
  } finally {
    console.log = original;
  }

  assert.ok(logs.some((line) => line.includes('Potential critical holes/conflicts detected')));
  assert.ok(logs.some((line) => line.includes('Missing out-of-scope section')));
});
