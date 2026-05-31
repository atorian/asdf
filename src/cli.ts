#!/usr/bin/env node
import 'dotenv/config';
import { Command } from 'commander';
import { DEFAULT_FEATURES_DIR, DEFAULT_PRODUCT_DESCRIPTION_PATH, DEFAULT_TECH_DIR, runFeaturesFlow, runIdeationFlow, runPlanFlow, runRefineFlow, runTechFlow } from './flow.js';
import { createTheme } from './theme.js';
import { createLlmFromEnv } from './provider.js';
import { SessionLogger } from './sessionLogger.js';
import { TokenUsageTracker } from './tokenUsage.js';
import type { LlmClient } from './types.js';

const program = new Command();

type SessionRuntime = {
  logger: SessionLogger;
  llm: LlmClient;
  usageTracker: TokenUsageTracker;
};

function modelName(): string {
  if ((process.env.ASDF_LLM ?? 'mock') === 'openrouter') return process.env.OPENROUTER_MODEL ?? 'openai/gpt-4o-mini';
  return 'mock';
}

async function withSession(command: string, data: Record<string, unknown>, run: (runtime: SessionRuntime) => Promise<void>): Promise<void> {
  const logger = new SessionLogger();
  const usageTracker = new TokenUsageTracker(process.stdout.isTTY ? () => {} : console.log);

  await logger.log('session_start', {
    command,
    provider: process.env.ASDF_LLM ?? 'mock',
    cwd: process.cwd(),
    logPath: logger.filePath,
    ...data,
  });

  try {
    const llm = createLlmFromEnv(process.env, { logger, usageTracker });
    await run({ logger, llm, usageTracker });
    await logger.log('session_end', {
      usage: usageTracker.snapshot(),
    });
  } catch (error) {
    await logger.log('session_error', {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      usage: usageTracker.snapshot(),
    });
    throw error;
  }
}

program
  .name('asdf')
  .description('Another Software Development Flow prototype CLI')
  .version('0.1.0');

program
  .command('ideate')
  .description('Run interview-driven ideation and write product description file')
  .option('-o, --output <path>', 'Output markdown file', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .action(async (options: { output: string }) => {
    await withSession('ideate', { outputPath: options.output }, async ({ logger, llm, usageTracker }) => {
      await runIdeationFlow(llm, options.output, {
        logger,
        tuiStatus: {
          provider: process.env.ASDF_LLM ?? 'mock',
          model: modelName(),
          logPath: logger.filePath,
          usageTracker,
        },
      });
    });
  });

program
  .command('features')
  .description('Generate a feature list and per-feature task checklists from the product description')
  .option('-i, --input <path>', 'Input product description markdown file', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .option('-d, --dir <path>', 'Output features directory', DEFAULT_FEATURES_DIR)
  .action(async (options: { input: string; dir: string }) => {
    await withSession('features', { inputPath: options.input, featuresDir: options.dir }, async ({ logger, llm, usageTracker }) => {
      await runFeaturesFlow(llm, options.input, options.dir, {
        logger,
        tuiStatus: {
          provider: process.env.ASDF_LLM ?? 'mock',
          model: modelName(),
          logPath: logger.filePath,
          usageTracker,
        },
      });
    });
  });

program
  .command('plan [feature]')
  .description('Run a technical spec interview for a feature (omit to pick from unfinished list) and write docs/features/<feature>-spec.md. Accepts a slug or an index number from docs/features/index.md.')
  .option('-d, --dir <path>', 'Features directory', DEFAULT_FEATURES_DIR)
  .option('-i, --input <path>', 'Product description path used for context', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .action(async (feature: string | undefined, options: { dir: string; input: string }) => {
    await withSession('plan', { feature, featuresDir: options.dir, inputPath: options.input }, async ({ logger, llm, usageTracker }) => {
      await runPlanFlow(llm, feature, options.dir, options.input, {
        logger,
        tuiStatus: {
          provider: process.env.ASDF_LLM ?? 'mock',
          model: modelName(),
          logPath: logger.filePath,
          usageTracker,
        },
      });
    });
  });

program
  .command('tech')
  .description('Propose a tech stack and principles based on existing features, review interactively, and write docs/tech/stack.md + docs/tech/principles.md')
  .option('-d, --dir <path>', 'Features directory', DEFAULT_FEATURES_DIR)
  .option('-i, --input <path>', 'Product description path used for context', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .option('-o, --out <path>', 'Output directory for tech docs', DEFAULT_TECH_DIR)
  .action(async (options: { dir: string; input: string; out: string }) => {
    await withSession('tech', { featuresDir: options.dir, inputPath: options.input, techDir: options.out }, async ({ logger, llm, usageTracker }) => {
      await runTechFlow(llm, options.dir, options.input, options.out, {
        logger,
        tuiStatus: {
          provider: process.env.ASDF_LLM ?? 'mock',
          model: modelName(),
          logPath: logger.filePath,
          usageTracker,
        },
      });
    });
  });

program
  .command('refine')
  .description('Read product description and report critical requirement holes/conflicts')
  .option('-i, --input <path>', 'Input markdown file', DEFAULT_PRODUCT_DESCRIPTION_PATH)
  .action(async (options: { input: string }) => {
    await withSession('refine', { inputPath: options.input }, async ({ logger, llm }) => {
      await runRefineFlow(llm, options.input, { logger });
    });
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  const theme = createTheme();
  const message = error instanceof Error ? error.message : String(error);
  // Force a newline first so the error isn't glued to whatever the last in-flow log line was.
  console.error(`\n${theme.warning(message)}`);
  if (process.env.ASDF_DEBUG === '1' && error instanceof Error && error.stack) {
    console.error(error.stack);
  }
  process.exitCode = 1;
});
