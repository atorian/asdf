import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runIdeationFlow, runRefineFlow } from '../dist/flow.js';
import { SmallContextMockLlm } from '../dist/mockLlm.js';
import { createPrompt } from '../dist/io.js';
import { createTheme, stripAnsi } from '../dist/theme.js';

function withScriptedAnswers(answers) {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(answers);
}

async function withWorkingDirectory(dir, fn) {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    await fn();
  } finally {
    process.chdir(previous);
  }
}

test('ideation flow writes product description with refined content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const output = join(dir, 'product-description.md');

  withScriptedAnswers([
    'A CLI that interviews founders and outputs product requirements.',
    'Solo indie hackers',
    'They have many rough ideas but struggle to turn them into concrete product descriptions',
    'A founder describes a rough product idea, answers usage-example questions, and receives a markdown description',
    'Before using it they have scattered notes, during the session they describe example usage, after it they have a clearer idea file',
    'Interview styles, saved sessions, idea comparison, and later planning workflows',
    'A founder with basic terminal experience creates 3 complete idea descriptions',
    'Persist markdown files on local disk',
    'Capture the user journey in concrete steps'
  ]);

  await runIdeationFlow(new SmallContextMockLlm(), output);
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  const content = await readFile(output, 'utf8');
  assert.match(content, /# Product Description/);
  assert.match(content, /## Refinement Rounds/);
  assert.match(content, /concrete example/i);
  assert.match(content, /other ideas/i);
  assert.doesNotMatch(content, /\bMVP\b|smallest useful version/i);
  assert.doesNotMatch(content, /out of scope/i);
});

test('ideation flow creates docs product description by default', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));

  await withWorkingDirectory(dir, async () => {
    withScriptedAnswers([
      'A CLI that interviews founders and outputs product requirements.',
      'Solo indie hackers',
      'They have many rough ideas but struggle to turn them into concrete product descriptions',
      'A founder describes a rough product idea, answers usage-example questions, and receives a markdown description',
      'Before using it they have scattered notes, during the session they describe example usage, after it they have a clearer idea file',
      'Interview styles, saved sessions, idea comparison, and later planning workflows',
      'A founder with basic terminal experience creates 3 complete idea descriptions',
      'Persist markdown files on local disk',
      'Capture the user journey in concrete steps'
    ]);

    await runIdeationFlow(new SmallContextMockLlm());
    delete process.env.ASDF_SCRIPTED_ANSWERS;

    const content = await readFile(join(dir, 'docs', 'product-description.md'), 'utf8');
    assert.match(content, /# Product Description/);
  });
});

test('ideation flow continues existing docs product description with refinement update', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const docsDir = join(dir, 'docs');
  const productDescription = join(docsDir, 'product-description.md');
  await mkdir(docsDir, { recursive: true });
  await writeFile(
    productDescription,
    '# Product Description\n\n## Initial Idea\nA CLI for shaping product ideas.\n',
    'utf8',
  );

  await withWorkingDirectory(dir, async () => {
    withScriptedAnswers([
      'Add saved sessions so a founder can continue idea discovery tomorrow.',
      'A founder opens yesterday session, adds a new usage example, and saves the updated idea brief.',
      'Before they have an old brief, during they add the saved-session example, after they have a richer document.',
      'Session names, recent sessions list, and export variations.',
      'Store local markdown on disk'
    ]);

    await runIdeationFlow(new SmallContextMockLlm());
    delete process.env.ASDF_SCRIPTED_ANSWERS;

    const content = await readFile(productDescription, 'utf8');
    assert.match(content, /A CLI for shaping product ideas/);
    assert.match(content, /## Refinement Update/);
    assert.match(content, /Got a new idea, change, or example to add\?/);
    assert.match(content, /saved sessions/i);
    assert.doesNotMatch(content, /\*\*What is the app idea in one paragraph\?\*\*/);
  });
});

test('refine flow reports missing usage examples without requiring out-of-scope decisions', async () => {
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
  assert.ok(logs.some((line) => line.includes('Missing concrete usage example')));
  assert.ok(!logs.some((line) => line.toLowerCase().includes('out of scope')));
});

test('mock model follow-up questions discover usage instead of asking for MVP or out-of-scope', async () => {
  const llm = new SmallContextMockLlm();
  const questions = await llm.nextQuestions({
    ideaSummary: 'A CLI for product discovery',
    interviewAnswers: [
      { question: 'What is the app idea in one paragraph?', answer: 'A CLI for product discovery' },
      { question: 'Who is this for?', answer: 'Founders' },
    ],
    previousRounds: [],
  });

  assert.ok(questions.some((q) => /example|usage|journey/i.test(q)));
  assert.ok(questions.some((q) => /ideas|variations|use cases/i.test(q)));
  assert.ok(!questions.some((q) => /\bMVP\b|smallest useful version|out of scope/i.test(q)));
});

test('mock model returns structured discovery questions with non-overlapping branches', async () => {
  const llm = new SmallContextMockLlm();
  const round = await llm.nextDiscoveryRound({
    ideaSummary: 'A CLI for product discovery',
    interviewAnswers: [
      { question: 'What is the rough idea?', answer: 'A CLI for product discovery' },
    ],
    discoveryAnswers: [],
    previousRounds: [],
  });

  assert.equal(typeof round.done, 'boolean');
  assert.ok(round.questions.length > 0);
  assert.ok(round.questions.length <= 5);

  const branches = new Set(round.questions.map((question) => question.branch));
  assert.equal(branches.size, round.questions.length);

  for (const question of round.questions) {
    assert.equal(typeof question.id, 'string');
    assert.equal(typeof question.text, 'string');
    assert.equal(typeof question.rationale, 'string');
    assert.ok(Array.isArray(question.dependsOn));
    assert.ok(question.choices.length >= 2);
    assert.ok(question.choices.length <= 5);
  }
});

test('prompt choice helper accepts a numbered choice', async () => {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(['2']);
  const prompt = createPrompt();

  const answer = await prompt.choose({
    question: 'What should the session produce?',
    rationale: 'This shapes the output document.',
    choices: ['Product description', 'Decision log', 'Feature inventory'],
  });

  prompt.close();
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.deepEqual(answer, {
    selectedChoice: 'Decision log',
    freeText: undefined,
  });
});

test('prompt choice helper accepts free text for every question', async () => {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(['A map of product risks']);
  const prompt = createPrompt();

  const answer = await prompt.choose({
    question: 'What should the session produce?',
    rationale: 'This shapes the output document.',
    choices: ['Product description', 'Decision log', 'Feature inventory'],
  });

  prompt.close();
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.deepEqual(answer, {
    selectedChoice: undefined,
    freeText: 'A map of product risks',
  });
});

test('theme can render colored interactive labels and plain scripted labels', () => {
  const colored = createTheme({ color: true });
  const plain = createTheme({ color: false });

  assert.match(colored.banner('Ideation'), /\x1b\[/);
  assert.match(colored.question(2, 6, 'Who is this for?'), /\x1b\[/);
  assert.equal(stripAnsi(colored.success('Saved product description')), '[ok] Saved product description');

  assert.equal(plain.banner('Ideation'), '== Ideation ==');
  assert.equal(plain.question(2, 6, 'Who is this for?'), '[2/6] Who is this for?');
  assert.equal(plain.promptMarker(), '> ');
});
