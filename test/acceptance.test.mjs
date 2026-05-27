import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const node = process.execPath;

test('cli ideate and refine commands run end-to-end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-acc-'));
  const output = join(dir, 'prd.md');

  const answers = JSON.stringify([
    'An app-owned requirement interview CLI.',
    'Product managers',
    'Unclear requirements',
    'Question flow and markdown output',
    'Small local models only',
    'PMs who can use terminal',
    '2 completed requirement docs per week',
    'No automatic task estimation',
    'Store local markdown on disk'
  ]);

  const ideate = spawnSync(node, ['dist/cli.js', 'ideate', '--output', output], {
    cwd: process.cwd(),
    env: { ...process.env, ASDF_SCRIPTED_ANSWERS: answers },
    encoding: 'utf8'
  });

  assert.equal(ideate.status, 0, ideate.stderr || ideate.stdout);
  const prd = await readFile(output, 'utf8');
  assert.match(prd, /Product Description/);

  const refine = spawnSync(node, ['dist/cli.js', 'refine', '--input', output], {
    cwd: process.cwd(),
    encoding: 'utf8'
  });

  assert.equal(refine.status, 0, refine.stderr || refine.stdout);
  assert.match(refine.stdout, /No critical holes\/conflicts found|Potential critical holes\/conflicts detected/);
});
