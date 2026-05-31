import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const node = process.execPath;

test('cli ideate and refine commands run end-to-end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const output = join(dir, 'docs', 'product-description.md');
  const cli = join(process.cwd(), 'dist', 'cli.js');

  const answers = JSON.stringify([
    'An app-owned requirement interview CLI.',
    'Product managers',
    'They start with unclear requirements and need a structured way to explore ideas.',
    'A PM opens the CLI, describes a new product idea, answers scenario questions, and gets a markdown idea brief.',
    'Before the session they have scattered notes, during it they walk through example usage, after it they share a clearer brief.',
    'Saved sessions, idea comparison, stakeholder interview templates, and a later planning command.',
    'PMs who can use terminal',
    'Store local markdown on disk',
    '1',
    '2',
    '3',
    'n'
  ]);

  const ideate = spawnSync(node, [cli, 'ideate'], {
    cwd: dir,
    env: { ...process.env, ASDF_SCRIPTED_ANSWERS: answers },
    encoding: 'utf8'
  });

  assert.equal(ideate.status, 0, ideate.stderr || ideate.stdout);
  assert.doesNotMatch(ideate.stdout, /\x1b\[/);
  const prd = await readFile(output, 'utf8');
  assert.match(prd, /Product Description/);
  assert.match(prd, /concrete example/i);
  assert.doesNotMatch(prd, /\bMVP\b|smallest useful version|out of scope/i);

  const refine = spawnSync(node, [cli, 'refine'], {
    cwd: dir,
    encoding: 'utf8'
  });

  assert.equal(refine.status, 0, refine.stderr || refine.stdout);
  assert.match(refine.stdout, /No critical holes\/conflicts found|Potential critical holes\/conflicts detected/);
});

test('cli ideate continues existing docs product description', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const docsDir = join(dir, 'docs');
  const output = join(docsDir, 'product-description.md');
  const cli = join(process.cwd(), 'dist', 'cli.js');
  await mkdir(docsDir, { recursive: true });
  await writeFile(output, '# Product Description\n\n## Initial Idea\nA local-first idea CLI.\n', 'utf8');

  const answers = JSON.stringify([
    'Add a way to resume yesterday idea session.',
    'A founder picks a saved session and adds one more concrete usage example.',
    'Before they have an existing document, during they extend it, after they have a richer brief.',
    'Session picker, recent files, and naming ideas.',
    'Store local markdown on disk',
    '1'
  ]);

  const ideate = spawnSync(node, [cli, 'ideate'], {
    cwd: dir,
    env: { ...process.env, ASDF_SCRIPTED_ANSWERS: answers },
    encoding: 'utf8'
  });

  assert.equal(ideate.status, 0, ideate.stderr || ideate.stdout);
  const content = await readFile(output, 'utf8');
  assert.match(content, /A local-first idea CLI/);
  assert.match(content, /## Discovery Update/);
  assert.match(content, /resume yesterday idea session/i);
});

test('cli features command writes feature files and index from existing description', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const docsDir = join(dir, 'docs');
  const productDescription = join(docsDir, 'product-description.md');
  const featuresDir = join(docsDir, 'features');
  const cli = join(process.cwd(), 'dist', 'cli.js');

  await mkdir(docsDir, { recursive: true });
  await writeFile(productDescription, '# Product Description\n\nA CLI for product discovery and feature planning.\n', 'utf8');

  const features = spawnSync(node, [cli, 'features'], {
    cwd: dir,
    env: { ...process.env, ASDF_SCRIPTED_ANSWERS: JSON.stringify([]) },
    encoding: 'utf8'
  });

  assert.equal(features.status, 0, features.stderr || features.stdout);
  const index = await readFile(join(featuresDir, 'index.md'), 'utf8');
  assert.match(index, /# Features/);
  assert.match(index, /Capture initial idea/);
  assert.match(index, /Plan features from idea/);

  const planFeatures = await readFile(join(featuresDir, 'plan-features.md'), 'utf8');
  assert.match(planFeatures, /## Behaviors/);
  assert.match(planFeatures, /- \[ \] User asks the tool to plan features/);
  assert.match(features.stdout, /Found product description/);
  assert.match(features.stdout, /Asking the model/);
  assert.match(features.stdout, /Wrote 3 feature file/);
});

test('cli plan command runs a per-behavior spec interview and writes a spec markdown file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const featuresDir = join(dir, 'docs', 'features');
  const featurePath = join(featuresDir, 'capture-initial-idea.md');
  const specPath = join(featuresDir, 'capture-initial-idea-spec-1.md');
  const productDescription = join(dir, 'docs', 'product-description.md');
  const cli = join(process.cwd(), 'dist', 'cli.js');

  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    featurePath,
    '# Capture initial idea\n\nA user can describe a rough product idea and receive a structured product description back.\n\n## Behaviors\n- [ ] User answers a sequence of guided ideation questions in the terminal.\n- [ ] User sees the resulting product description saved as a markdown file they can open and edit.\n',
    'utf8',
  );
  await writeFile(productDescription, '# Product Description\n\nA CLI for product discovery.\n', 'utf8');

  // Behavior pick = 1, then 4 spec discovery answers.
  const plan = spawnSync(node, [cli, 'plan', 'capture-initial-idea'], {
    cwd: dir,
    env: { ...process.env, ASDF_SCRIPTED_ANSWERS: JSON.stringify(['1', '1', '1', '1', '1']) },
    encoding: 'utf8'
  });

  assert.equal(plan.status, 0, plan.stderr || plan.stdout);
  assert.match(plan.stdout, /Found feature/);
  assert.match(plan.stdout, /Planning behavior 1/);
  assert.match(plan.stdout, /Saved spec to/);
  const spec = await readFile(specPath, 'utf8');
  assert.match(spec, /# Capture initial idea: behavior 1 Spec/);
  assert.match(spec, /## Behavior/);
  assert.match(spec, /## Resolved Design Decisions/);
});

test('cli tech command writes stack.md and principles.md from existing features', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const featuresDir = join(dir, 'docs', 'features');
  const techDir = join(dir, 'docs', 'tech');
  const productDescription = join(dir, 'docs', 'product-description.md');
  const cli = join(process.cwd(), 'dist', 'cli.js');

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
  await writeFile(productDescription, '# Product Description\n\nA CLI for product discovery.\n', 'utf8');

  const tech = spawnSync(node, [cli, 'tech'], {
    cwd: dir,
    env: { ...process.env, ASDF_SCRIPTED_ANSWERS: JSON.stringify(['1', '1', '1', '1']) },
    encoding: 'utf8'
  });

  assert.equal(tech.status, 0, tech.stderr || tech.stdout);
  assert.match(tech.stdout, /Loaded 1 feature/);
  const stack = await readFile(join(techDir, 'stack.md'), 'utf8');
  assert.match(stack, /^# Stack/);
  assert.match(stack, /TypeScript on Node.js 22\+/);
  const principles = await readFile(join(techDir, 'principles.md'), 'utf8');
  assert.match(principles, /^# Principles/);
});

test('cli writes a session log when provider configuration fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const cli = join(process.cwd(), 'dist', 'cli.js');

  const ideate = spawnSync(node, [cli, 'ideate'], {
    cwd: dir,
    env: {
      ...process.env,
      ASDF_LLM: 'openrouter',
      OPENROUTER_API_KEY: 'not-an-openrouter-key',
    },
    encoding: 'utf8'
  });

  assert.notEqual(ideate.status, 0);

  const sessionDir = join(dir, 'docs', 'sessions');
  const files = await readdir(sessionDir);
  assert.equal(files.length, 1);

  const events = (await readFile(join(sessionDir, files[0]), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

  assert.equal(events[0].type, 'session_start');
  assert.equal(events.at(-1).type, 'session_error');
  assert.match(events.at(-1).data.message, /OPENROUTER_API_KEY appears malformed/);
});
