import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFeaturesFlow, runIdeationFlow, runPlanFlow, runRefineFlow, runTechFlow } from '../dist/flow.js';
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
  assert.match(index, /^1\. \[ \] \[Capture initial idea\]\(\.\/capture-initial-idea\.md\)/m);
  assert.match(index, /^2\. \[ \] \[Plan features from idea\]\(\.\/plan-features\.md\)/m);
  assert.match(index, /^3\. \[ \] \[Track per-feature progress\]\(\.\/track-progress\.md\)/m);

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

test('plan flow writes a per-behavior spec file derived from feature and spec discovery answers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const featurePath = join(featuresDir, 'capture-initial-idea.md');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    featurePath,
    '# Capture initial idea\n\nA user can describe a rough product idea and receive a structured product description back.\n\n## Behaviors\n- [ ] User answers a sequence of guided ideation questions in the terminal.\n- [ ] User sees the resulting product description saved as a markdown file they can open and edit.\n',
    'utf8',
  );
  await writeFile(descriptionPath, '# Product Description\n\nA CLI for product discovery.\n', 'utf8');

  // Behavior pick = 1, then 4 spec discovery answers.
  withScriptedAnswers(['1', '1', '1', '1', '1']);
  try {
    await runPlanFlow(new SmallContextMockLlm(), 'capture-initial-idea', featuresDir, descriptionPath);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const spec = await readFile(join(featuresDir, 'capture-initial-idea-spec-1.md'), 'utf8');
  assert.match(spec, /# Capture initial idea: behavior 1 Spec/);
  assert.match(spec, /## Behavior/);
  assert.match(spec, /User answers a sequence of guided ideation questions/);
  assert.match(spec, /## Goal/);
  assert.match(spec, /## Resolved Design Decisions/);
  assert.match(spec, /### architecture|### data|### failure|### tests/);
  assert.match(spec, /## Open Implementation Questions/);
  // The second behavior should not have been written.
  await assert.rejects(readFile(join(featuresDir, 'capture-initial-idea-spec-2.md'), 'utf8'));
});

test('plan flow accepts a free-text answer via the Other option in spec discovery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'capture-initial-idea.md'),
    '# Capture initial idea\n\nA user can describe a rough product idea.\n\n## Behaviors\n- [ ] User answers ideation questions.\n',
    'utf8',
  );

  // Behavior pick = 1.
  // Spec round 1 has 4 questions. Mock architecture choices = 4 items; Other is at index 5.
  // For Q1 pick Other (5) then provide free text; for Q2-Q4 pick 1.
  withScriptedAnswers(['1', '5', 'My bespoke architecture decision', '1', '1', '1']);
  try {
    await runPlanFlow(new SmallContextMockLlm(), 'capture-initial-idea', featuresDir);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const spec = await readFile(join(featuresDir, 'capture-initial-idea-spec-1.md'), 'utf8');
  assert.match(spec, /My bespoke architecture decision/);
});

test('plan flow lets the user pick a specific behavior to spec', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'capture-initial-idea.md'),
    '# Capture initial idea\n\nA user can describe a rough product idea.\n\n## Behaviors\n- [ ] First behavior text.\n- [ ] Second behavior text.\n- [ ] Third behavior text.\n',
    'utf8',
  );

  // Behavior pick = 2 (second behavior), then 4 spec discovery answers.
  withScriptedAnswers(['2', '1', '1', '1', '1']);
  try {
    await runPlanFlow(new SmallContextMockLlm(), 'capture-initial-idea', featuresDir);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const spec = await readFile(join(featuresDir, 'capture-initial-idea-spec-2.md'), 'utf8');
  assert.match(spec, /# Capture initial idea: behavior 2 Spec/);
  assert.match(spec, /Second behavior text\./);
});

test('plan flow warns and exits cleanly when the feature file is missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });

  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await runPlanFlow(new SmallContextMockLlm(), 'unknown-feature', featuresDir, descriptionPath);
  } finally {
    console.log = original;
  }

  assert.ok(logs.some((line) => line.includes('No feature file at')));
  await assert.rejects(readFile(join(featuresDir, 'unknown-feature-spec-1.md'), 'utf8'));
});

test('plan flow lets the user pick an unfinished feature from the index when no slug is given', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'index.md'),
    '# Features\n\n1. [ ] [Capture initial idea](./capture-initial-idea.md) — first\n2. [ ] [Plan features from idea](./plan-features.md) — second\n',
    'utf8',
  );
  await writeFile(
    join(featuresDir, 'capture-initial-idea.md'),
    '# Capture initial idea\n\nA user can describe a rough product idea.\n\n## Behaviors\n- [ ] User answers ideation questions.\n',
    'utf8',
  );
  await writeFile(
    join(featuresDir, 'plan-features.md'),
    '# Plan features from idea\n\nA user can plan features from an idea.\n\n## Behaviors\n- [ ] User asks the tool to plan features.\n',
    'utf8',
  );
  // capture-initial-idea has all behaviors specced → finished.
  await writeFile(
    join(featuresDir, 'capture-initial-idea-spec-1.md'),
    '# Capture initial idea: behavior 1 Spec\n\nAlready written.\n',
    'utf8',
  );
  await writeFile(descriptionPath, '# Product Description\n\nA CLI for product discovery.\n', 'utf8');

  // Feature pick = 1 (only one unfinished, which is index.md #2),
  // Behavior pick = 1, then 4 spec discovery answers.
  withScriptedAnswers(['1', '1', '1', '1', '1', '1']);
  try {
    await runPlanFlow(new SmallContextMockLlm(), undefined, featuresDir, descriptionPath);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const spec = await readFile(join(featuresDir, 'plan-features-spec-1.md'), 'utf8');
  assert.match(spec, /# Plan features from idea: behavior 1 Spec/);
});

test('plan flow resolves a numeric feature argument from the index', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'index.md'),
    '# Features\n\n1. [ ] [Capture initial idea](./capture-initial-idea.md) — first\n2. [ ] [Plan features from idea](./plan-features.md) — second\n',
    'utf8',
  );
  await writeFile(
    join(featuresDir, 'plan-features.md'),
    '# Plan features from idea\n\nA user can plan features.\n\n## Behaviors\n- [ ] User runs plan-features.\n',
    'utf8',
  );
  await writeFile(descriptionPath, '# Product Description\n\nA CLI.\n', 'utf8');

  // Feature arg = '2', behavior pick = 1, then 4 spec discovery answers.
  withScriptedAnswers(['1', '1', '1', '1', '1']);
  try {
    await runPlanFlow(new SmallContextMockLlm(), '2', featuresDir, descriptionPath);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const spec = await readFile(join(featuresDir, 'plan-features-spec-1.md'), 'utf8');
  assert.match(spec, /# Plan features from idea: behavior 1 Spec/);
});

test('plan flow reports when every indexed feature already has every behavior specced', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'index.md'),
    '# Features\n\n1. [ ] [Only feature](./only-feature.md) — done\n',
    'utf8',
  );
  await writeFile(join(featuresDir, 'only-feature.md'), '# Only feature\n\nSummary.\n\n## Behaviors\n- [ ] Behavior.\n', 'utf8');
  await writeFile(join(featuresDir, 'only-feature-spec-1.md'), '# Only feature: behavior 1 Spec\n\nAlready specced.\n', 'utf8');

  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await runPlanFlow(new SmallContextMockLlm(), undefined, featuresDir);
  } finally {
    console.log = original;
  }

  assert.ok(logs.some((line) => line.includes('All features already have specs')));
});

test('plan flow reports when the picked feature has all its behaviors specced already', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'plan-features.md'),
    '# Plan features from idea\n\nA user can turn an existing product description into a working feature list.\n\n## Behaviors\n- [ ] User asks the tool to plan features.\n- [ ] User opens per-feature spec files.\n',
    'utf8',
  );
  await writeFile(join(featuresDir, 'plan-features-spec-1.md'), '# Plan features: behavior 1 Spec\n\nDone.\n', 'utf8');
  await writeFile(join(featuresDir, 'plan-features-spec-2.md'), '# Plan features: behavior 2 Spec\n\nDone.\n', 'utf8');

  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await runPlanFlow(new SmallContextMockLlm(), 'plan-features', featuresDir);
  } finally {
    console.log = original;
  }

  assert.ok(
    logs.some((line) => line.includes('already have specs')),
    `expected an 'already have specs' log line; got: ${JSON.stringify(logs)}`,
  );
});

test('tech flow runs an interactive discovery and writes stack.md and principles.md', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const techDir = join(dir, 'docs', 'tech');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    join(featuresDir, 'index.md'),
    '# Features\n\n1. [ ] [Sample feature](./sample-feature.md) — first\n',
    'utf8',
  );
  await writeFile(
    join(featuresDir, 'sample-feature.md'),
    '# Sample feature\n\nA user can do a thing.\n\n## Behaviors\n- [ ] User runs the command.\n',
    'utf8',
  );
  await writeFile(descriptionPath, '# Product Description\n\nA CLI for product discovery.\n', 'utf8');

  // Mock asks 2 questions per round, up to 4 branches; we answer the first option each time.
  withScriptedAnswers(['1', '1', '1', '1']);
  try {
    await runTechFlow(new SmallContextMockLlm(), featuresDir, descriptionPath, techDir);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const stack = await readFile(join(techDir, 'stack.md'), 'utf8');
  assert.match(stack, /^# Stack/);
  assert.match(stack, /TypeScript on Node.js 22\+/);
  assert.doesNotMatch(stack, /^# Principles/m);

  const principles = await readFile(join(techDir, 'principles.md'), 'utf8');
  assert.match(principles, /^# Principles/);
  assert.match(principles, /## Code organization/);
  assert.doesNotMatch(principles, /^# Stack/m);
});

test('tech flow accepts a free-text tech answer via the Other option', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const techDir = join(dir, 'docs', 'tech');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(descriptionPath, '# Product Description\n\nA CLI.\n', 'utf8');

  // Q1 = pick "Other" (index 4 since first round returns 3 options + Other),
  // free text answer, then Q2/Q3/Q4 pick option 1.
  withScriptedAnswers(['4', 'Rust + custom stdlib', '1', '1', '1']);
  try {
    await runTechFlow(new SmallContextMockLlm(), featuresDir, descriptionPath, techDir);
  } finally {
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  const stack = await readFile(join(techDir, 'stack.md'), 'utf8');
  assert.match(stack, /Rust \+ custom stdlib/);
});

test('tech flow runs even when no features or product description exist', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const featuresDir = join(dir, 'docs', 'features');
  const techDir = join(dir, 'docs', 'tech');
  const descriptionPath = join(dir, 'docs', 'product-description.md');
  await mkdir(featuresDir, { recursive: true });

  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  withScriptedAnswers(['1', '1', '1', '1']);
  try {
    await runTechFlow(new SmallContextMockLlm(), featuresDir, descriptionPath, techDir);
  } finally {
    console.log = original;
    delete process.env.ASDF_SCRIPTED_ANSWERS;
  }

  assert.ok(
    logs.some((line) => line.includes('No features or product description found')),
    `expected a warning about missing context; got: ${JSON.stringify(logs)}`,
  );
  const stack = await readFile(join(techDir, 'stack.md'), 'utf8');
  assert.match(stack, /^# Stack/);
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
