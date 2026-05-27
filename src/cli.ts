#!/usr/bin/env node
import { runIdeationFlow, runRefineFlow } from './flow.js';
import { SmallContextMockLlm } from './mockLlm.js';

type CommandName = 'ideate' | 'refine';

function readOption(args: string[], shortFlag: string, longFlag: string, fallback: string): string {
  const shortIndex = args.indexOf(shortFlag);
  if (shortIndex >= 0 && args[shortIndex + 1]) {
    return args[shortIndex + 1];
  }

  const longIndex = args.indexOf(longFlag);
  if (longIndex >= 0 && args[longIndex + 1]) {
    return args[longIndex + 1];
  }

  return fallback;
}

function printHelp(): void {
  console.log(`asdf 0.1.0\n\nUsage:\n  asdf ideate [-o|--output <path>]\n  asdf refine [-i|--input <path>]\n\nCommands:\n  ideate   Run interview-driven ideation and write product description file\n  refine   Read product description and report critical requirement holes/conflicts`);
}

async function main(argv: string[]): Promise<void> {
  const llm = new SmallContextMockLlm();
  const [command, ...args] = argv;

  if (!command || command === '-h' || command === '--help') {
    printHelp();
    return;
  }

  if (command === 'ideate') {
    const output = readOption(args, '-o', '--output', 'product-description.md');
    await runIdeationFlow(llm, output);
    return;
  }

  if (command === 'refine') {
    const input = readOption(args, '-i', '--input', 'product-description.md');
    await runRefineFlow(llm, input);
    return;
  }

  console.error(`Unknown command: ${command as CommandName}`);
  printHelp();
  process.exitCode = 1;
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error('Fatal error:', error);
  process.exitCode = 1;
});
