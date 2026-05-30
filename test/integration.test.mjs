import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFeaturesFlow, runIdeationFlow, runRefineFlow } from '../dist/flow.js';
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
    '1',
    '1',
    '1',
    '1',
    '1',
    'n'
  ]);

  await runIdeationFlow(new SmallContextMockLlm(), output);
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  const content = await readFile(output, 'utf8');
  assert.match(content, /# Product Description/);
  assert.match(content, /## Resolved Decisions/);
  assert.match(content, /### user\/context|### output artifact|### workflow/);
  assert.match(content, /Product description|Decision log|Feature inventory|Risk map|User journey/);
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
      '1',
      '1',
      '1',
      '1',
      '1',
      'n'
    ]);

    await runIdeationFlow(new SmallContextMockLlm());
    delete process.env.ASDF_SCRIPTED_ANSWERS;

    const content = await readFile(join(dir, 'docs', 'product-description.md'), 'utf8');
    assert.match(content, /# Product Description/);
  });
});

test('ideation flow continues existing docs product description with discovery update', async () => {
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
      '1',
      '1',
      '1',
      '1',
      '1'
    ]);

    await runIdeationFlow(new SmallContextMockLlm());
    delete process.env.ASDF_SCRIPTED_ANSWERS;

    const content = await readFile(productDescription, 'utf8');
    assert.match(content, /A CLI for shaping product ideas/);
    assert.match(content, /## Discovery Update/);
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

test('mock model discovery questions explore distinct decision branches', async () => {
  const llm = new SmallContextMockLlm();
  const round = await llm.nextDiscoveryRound({
    ideaSummary: 'A CLI for product discovery',
    interviewAnswers: [
      { question: 'What is the rough idea?', answer: 'A CLI for product discovery' },
    ],
    discoveryAnswers: [],
    previousRounds: [],
  });

  assert.equal(round.done, false);
  assert.ok(round.questions.length <= 5);
  assert.ok(round.questions.some((q) => q.branch === 'workflow'));
  assert.ok(round.questions.some((q) => q.choices.includes('Yes') && q.choices.includes('No')));
  assert.ok(!round.questions.some((q) => /\bMVP\b|smallest useful version|out of scope/i.test(q.text)));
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

class FiveRoundLlm {
  constructor() {
    this.calls = 0;
  }

  async nextDiscoveryRound() {
    this.calls += 1;
    return {
      done: false,
      questions: [
        {
          id: `round-${this.calls}`,
          text: `Question ${this.calls}`,
          rationale: 'Each round should ask one question.',
          choices: ['Choice A', 'Choice B'],
          branch: `branch-${this.calls}`,
          dependsOn: [],
        },
      ],
    };
  }

  async finalizeDescription(input) {
    return JSON.stringify({
      discoveryAnswerCount: input.discoveryAnswers.length,
      branches: input.discoveryAnswers.map((answer) => answer.branch),
    });
  }

  async reviewDescription() {
    return [];
  }
}

test('ideation flow stores selected choices and free text discovery answers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const output = join(dir, 'product-description.md');
  const events = [];

  withScriptedAnswers([
    'A CLI that helps explore product ideas.',
    'Founders',
    'They have a vague product concept.',
    'They answer guided prompts and get a clear artifact.',
    'Before they have notes, during they choose directions, after they have markdown.',
    'Risk maps, decision logs, and team handoff notes.',
    '1',
    'A custom artifact focused on risks',
    '1',
    '1',
    '1',
    'n',
  ]);

  await runIdeationFlow(new SmallContextMockLlm(), output, {
    logger: { log: async (type, data) => events.push({ type, data }) },
  });
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  const content = await readFile(output, 'utf8');
  assert.match(content, /## Resolved Decisions/);
  assert.match(content, /### user\/context|### output artifact|### workflow/);
  assert.match(content, /Founder|Product manager|Engineer|Designer|Team lead/);
  assert.match(content, /A custom artifact focused on risks/);
  assert.equal(events.filter((event) => event.type === 'discovery_round').length, 2);
  assert.deepEqual(
    events.find((event) => event.type === 'discovery_stop')?.data,
    { reason: 'model_done', round: 2 },
  );
});

test('ideation flow stops after five structured discovery rounds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const output = join(dir, 'product-description.md');
  const llm = new FiveRoundLlm();
  const events = [];

  withScriptedAnswers([
    'A CLI that helps explore product ideas.',
    'Founders',
    'They have a vague product concept.',
    'They answer guided prompts and get a clear artifact.',
    'Before they have notes, during they choose directions, after they have markdown.',
    'Risk maps, decision logs, and team handoff notes.',
    '1',
    '1',
    '1',
    '1',
    '1',
    'n',
  ]);

  await runIdeationFlow(llm, output, {
    logger: { log: async (type, data) => events.push({ type, data }) },
  });
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.equal(llm.calls, 5);
  assert.equal(events.filter((event) => event.type === 'discovery_round').length, 5);
  assert.deepEqual(
    events.find((event) => event.type === 'discovery_stop')?.data,
    { reason: 'max_rounds', round: 5 },
  );
  const content = await readFile(output, 'utf8');
  assert.match(content, /discoveryAnswerCount":5/);
});

test('features flow writes per-feature markdown files and an index from the description', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const docsDir = join(dir, 'docs');
  const productDescription = join(docsDir, 'product-description.md');
  const featuresDir = join(docsDir, 'features');
  await mkdir(docsDir, { recursive: true });
  await writeFile(productDescription, '# Product Description\n\nA CLI for product discovery and feature planning.\n', 'utf8');

  await runFeaturesFlow(new SmallContextMockLlm(), productDescription, featuresDir);

  const index = await readFile(join(featuresDir, 'index.md'), 'utf8');
  assert.match(index, /# Features/);
  assert.match(index, /\[ \] \[Capture initial idea\]\(\.\/capture-initial-idea\.md\)/);
  assert.match(index, /\[ \] \[Plan features from idea\]\(\.\/plan-features\.md\)/);

  const captureIdea = await readFile(join(featuresDir, 'capture-initial-idea.md'), 'utf8');
  assert.match(captureIdea, /# Capture initial idea/);
  assert.match(captureIdea, /## Behaviors/);
  assert.match(captureIdea, /- \[ \] User answers a sequence of guided ideation questions/);

  const planFeatures = await readFile(join(featuresDir, 'plan-features.md'), 'utf8');
  assert.match(planFeatures, /- \[ \] User asks the tool to plan features/);
});

test('features flow keeps existing files when overwrite is declined', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const docsDir = join(dir, 'docs');
  const productDescription = join(docsDir, 'product-description.md');
  const featuresDir = join(docsDir, 'features');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(productDescription, '# Product Description\n\nA CLI for product discovery.\n', 'utf8');
  await writeFile(join(featuresDir, 'keep-me.md'), '# Keep me\n\nHand-written feature notes.\n', 'utf8');

  withScriptedAnswers(['n']);
  try {
    await runFeaturesFlow(new SmallContextMockLlm(), productDescription, featuresDir);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const kept = await readFile(join(featuresDir, 'keep-me.md'), 'utf8');
  assert.match(kept, /Hand-written feature notes/);
  await assert.rejects(readFile(join(featuresDir, 'index.md'), 'utf8'));
});

test('ideation flow chains into features when prompted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));

  await withWorkingDirectory(dir, async () => {
    withScriptedAnswers([
      'A CLI that interviews founders and outputs product requirements.',
      'Solo indie hackers',
      'They have many rough ideas but struggle to turn them into concrete product descriptions',
      'A founder describes a rough product idea, answers usage-example questions, and receives a markdown description',
      'Before using it they have scattered notes, during the session they describe example usage, after it they have a clearer idea file',
      'Interview styles, saved sessions, idea comparison, and later planning workflows',
      '1',
      '1',
      '1',
      '1',
      '1',
      'y',
    ]);

    try {
      await runIdeationFlow(new SmallContextMockLlm());
    } finally {
      delete process.env.ASDF_SCRIPTED_ANSWERS;
    }

    const index = await readFile(join(dir, 'docs', 'features', 'index.md'), 'utf8');
    assert.match(index, /Capture initial idea/);
    const captureIdea = await readFile(join(dir, 'docs', 'features', 'capture-initial-idea.md'), 'utf8');
    assert.match(captureIdea, /## Behaviors/);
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
