import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

test('prompt renderer uses Ink instead of OpenTUI', async () => {
  const source = await readFile(join(process.cwd(), 'src', 'inkPrompt.tsx'), 'utf8');

  assert.match(source, /from 'ink'/);
  assert.doesNotMatch(source, /@opentui/);
});
