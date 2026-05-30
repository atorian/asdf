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
