#!/usr/bin/env node
import { Command } from 'commander';
import { runIdeationFlow, runRefineFlow } from './flow.js';
import { SmallContextMockLlm } from './mockLlm.js';

const program = new Command();
const llm = new SmallContextMockLlm();

program
  .name('asdf')
  .description('Another Software Development Flow prototype CLI')
  .version('0.1.0');

program
  .command('ideate')
  .description('Run interview-driven ideation and write product description file')
  .option('-o, --output <path>', 'Output markdown file', 'product-description.md')
  .action(async (options: { output: string }) => {
    await runIdeationFlow(llm, options.output);
  });

program
  .command('refine')
  .description('Read product description and report critical requirement holes/conflicts')
  .option('-i, --input <path>', 'Input markdown file', 'product-description.md')
  .action(async (options: { input: string }) => {
    await runRefineFlow(llm, options.input);
  });

program.parseAsync(process.argv);
