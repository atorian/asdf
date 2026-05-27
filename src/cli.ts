#!/usr/bin/env node
import 'dotenv/config';
import { Command } from 'commander';
import { DEFAULT_PRODUCT_DESCRIPTION_PATH, runIdeationFlow, runRefineFlow } from './flow.js';
import { createLlmFromEnv } from './provider.js';
import { SessionLogger } from './sessionLogger.js';

const program = new Command();
const logger = new SessionLogger();
const llm = createLlmFromEnv(process.env, logger);

program
  .name('asdf')
  .description('Another Software Development Flow prototype CLI')
  .version('0.1.0');

program
  .command('ideate')
  .description('Run interview-driven ideation and write product description file')
  .option('-o, --output <path>', 'Output markdown file', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .action(async (options: { output: string }) => {
    await logger.log('session_start', {
      command: 'ideate',
      provider: process.env.ASDF_LLM ?? 'mock',
      cwd: process.cwd(),
      outputPath: options.output,
      logPath: logger.filePath,
    });
    await runIdeationFlow(llm, options.output, { logger });
  });

program
  .command('refine')
  .description('Read product description and report critical requirement holes/conflicts')
  .option('-i, --input <path>', 'Input markdown file', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .action(async (options: { input: string }) => {
    await logger.log('session_start', {
      command: 'refine',
      provider: process.env.ASDF_LLM ?? 'mock',
      cwd: process.cwd(),
      inputPath: options.input,
      logPath: logger.filePath,
    });
    await runRefineFlow(llm, options.input, { logger });
  });

program.parseAsync(process.argv).catch(async (error: unknown) => {
  await logger.log('session_error', {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  throw error;
});
