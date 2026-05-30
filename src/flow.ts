import { access, mkdir, readdir, unlink, writeFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { DiscoveryAnswer, DiscoveryQuestion, DiscoveryRound, FeatureSpec, LlmClient, RequirementAnswer, RequirementState } from './types.js';
import { createPrompt } from './io.js';
import { createTheme } from './theme.js';
import type { SessionLoggerLike } from './sessionLogger.js';
import type { InkPromptStatus } from './inkPrompt.js';

const INTERVIEW_QUESTIONS = [
  'What is the app idea in one paragraph?',
  'Who is this for?',
  'What situation or problem makes them look for something like this?',
  'Describe one concrete example of someone using this successfully.',
  'What happens before, during, and after that example?',
  'What other ideas, variations, or use cases should we capture before narrowing?',
];

export const DEFAULT_PRODUCT_DESCRIPTION_PATH = 'docs/product-description.md';
export const DEFAULT_FEATURES_DIR = 'docs/features';

const CONTINUE_QUESTION = 'Got a new idea, change, or example to add?';
const PLAN_FEATURES_QUESTION = 'Generate a feature list now? (y/n)';
const OVERWRITE_FEATURES_QUESTION = 'Features already exist. Overwrite them? (y/n)';
const MAX_DISCOVERY_ROUNDS = 5;
const MAX_QUESTIONS_PER_ROUND = 5;

function isYes(answer: string): boolean {
  return /^y(es)?$/i.test(answer.trim());
}

type FlowOptions = {
  logger?: SessionLoggerLike;
  tuiStatus?: InkPromptStatus;
};

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function ensureParentDirectory(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
}

async function askDiscoveryRound(
  llm: LlmClient,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  state: RequirementState,
  logger?: SessionLoggerLike,
): Promise<boolean> {
  const round = await llm.nextDiscoveryRound({
    ideaSummary: state.ideaSummary,
    interviewAnswers: state.interviewAnswers,
    discoveryAnswers: state.discoveryAnswers,
    previousRounds: state.discoveryRounds,
  });

  const questions = round.questions.slice(0, MAX_QUESTIONS_PER_ROUND);
  const storedRound: DiscoveryRound = { done: round.done, questions };
  state.discoveryRounds.push(storedRound);

  await logger?.log('discovery_round', {
    round: state.discoveryRounds.length,
    done: storedRound.done,
    questions,
  });

  if (storedRound.done || questions.length === 0) {
    await logger?.log('discovery_stop', {
      reason: storedRound.done ? 'model_done' : 'no_questions',
      round: state.discoveryRounds.length,
    });
    return false;
  }

  if (!ui.isTui) console.log(`\n${theme.followUpRound(state.discoveryRounds.length)}`);
  for (const [index, question] of questions.entries()) {
    const answer = await askDiscoveryQuestion(ui, question, {
      answered: index,
      total: questions.length,
    });
    state.discoveryAnswers.push(answer);
  }

  return true;
}

async function askDiscoveryQuestion(
  ui: ReturnType<typeof createPrompt>,
  question: DiscoveryQuestion,
  progress: { answered: number; total: number },
): Promise<DiscoveryAnswer> {
  const answer = await ui.choose({
    question: question.text,
    rationale: question.rationale,
    choices: question.choices,
  }, {
    title: 'discovery',
    progress,
  });

  return {
    questionId: question.id,
    question: question.text,
    rationale: question.rationale,
    branch: question.branch,
    choices: question.choices,
    selectedChoice: answer.selectedChoice,
    freeText: answer.freeText,
  };
}

async function runDiscoveryLoop(
  llm: LlmClient,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  state: RequirementState,
  logger?: SessionLoggerLike,
): Promise<void> {
  let round = 1;
  while (round <= MAX_DISCOVERY_ROUNDS) {
    const shouldContinue = await askDiscoveryRound(llm, ui, theme, state, logger);
    if (!shouldContinue) return;
    round += 1;
  }

  await logger?.log('discovery_stop', {
    reason: 'max_rounds',
    round: MAX_DISCOVERY_ROUNDS,
  });
}

function formatDiscoveryUpdate(state: RequirementState): string {
  const decisionsByBranch = state.discoveryAnswers.reduce<Record<string, DiscoveryAnswer[]>>((acc, answer) => {
    acc[answer.branch] = [...(acc[answer.branch] ?? []), answer];
    return acc;
  }, {});

  const sections = Object.entries(decisionsByBranch).flatMap(([branch, answers]) => [
    `### ${branch}`,
    ...answers.map((answer) => `- **${answer.question}** ${answer.freeText || answer.selectedChoice || ''}`),
    '',
  ]);

  return [
    '## Discovery Update',
    '',
    '### Context',
    ...state.interviewAnswers.map((a) => `- **${a.question}** ${a.answer}`),
    '',
    ...sections,
  ].join('\n');
}

export async function runIdeationFlow(
  llm: LlmClient,
  outputPath = DEFAULT_PRODUCT_DESCRIPTION_PATH,
  options: FlowOptions = {},
): Promise<void> {
  const theme = createTheme();
  const ui = createPrompt({ theme, logger: options.logger, tuiStatus: options.tuiStatus });
  const out = resolve(outputPath);
  try {
    if (outputPath === DEFAULT_PRODUCT_DESCRIPTION_PATH && await fileExists(out)) {
      if (!ui.isTui) console.log(theme.banner('Continue product discovery'));
      const existingDescription = await readFile(out, 'utf8');
      const answer = await ui.ask(CONTINUE_QUESTION, {
        title: 'continue discovery',
        progress: { answered: 0, total: 1 },
      });
      const state: RequirementState = {
        ideaSummary: `${existingDescription}\n\n${CONTINUE_QUESTION}\n${answer}`,
        interviewAnswers: [{ question: CONTINUE_QUESTION, answer }],
        discoveryAnswers: [],
        discoveryRounds: [],
      };

      await runDiscoveryLoop(llm, ui, theme, state, options.logger);
      const update = formatDiscoveryUpdate(state);
      await writeFile(out, `${existingDescription.trimEnd()}\n\n${update}\n`, 'utf8');
      await options.logger?.log('product_description_updated', { path: out });
      console.log(`\n${theme.success(`Updated product description at ${theme.path(out)}`)}`);
      return;
    }

    if (!ui.isTui) console.log(theme.banner('Ideation flow'));
    const interviewAnswers: RequirementAnswer[] = [];

    for (const [index, question] of INTERVIEW_QUESTIONS.entries()) {
      const answer = await ui.ask(question, {
        title: 'ideation',
        progress: {
          answered: index,
          total: INTERVIEW_QUESTIONS.length,
        },
      });
      interviewAnswers.push({ question, answer });
    }

    const ideaSummary = interviewAnswers[0]?.answer ?? '';

    const state: RequirementState = {
      ideaSummary,
      interviewAnswers,
      discoveryAnswers: [],
      discoveryRounds: [],
    };

    await runDiscoveryLoop(llm, ui, theme, state, options.logger);

    const description = await llm.finalizeDescription(state);
    await ensureParentDirectory(out);
    await writeFile(out, description, 'utf8');
    await options.logger?.log('product_description_saved', { path: out });
    const savedMessage = `Saved product description to ${theme.path(out)}`;
    console.log(`\n${theme.success(savedMessage)}`);

    const planAnswer = await ui.ask(PLAN_FEATURES_QUESTION, {
      title: 'plan features',
      progress: { answered: 0, total: 1 },
    });
    if (isYes(planAnswer)) {
      if (!ui.isTui) console.log(theme.banner('Plan features'));
      await generateFeatures(llm, description, DEFAULT_FEATURES_DIR, ui, theme, options.logger);
    } else {
      await options.logger?.log('plan_features_skipped', {});
      console.log(theme.dim('Run `asdf features` when you are ready to plan features.'));
    }
  } finally {
    ui.close();
  }
}

async function listFeatureFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter((name) => name.endsWith('.md'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function renderFeatureFile(feature: FeatureSpec): string {
  const behaviors = feature.behaviors.map((behavior) => `- [ ] ${behavior}`).join('\n');
  return `# ${feature.title}\n\n${feature.summary}\n\n## Behaviors\n${behaviors}\n`;
}

function renderFeaturesIndex(features: FeatureSpec[]): string {
  const lines = features.map((feature) => `- [ ] [${feature.title}](./${feature.slug}.md) — ${feature.summary}`);
  return `# Features\n\n${lines.join('\n')}\n`;
}

async function generateFeatures(
  llm: LlmClient,
  description: string,
  featuresDir: string,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  logger?: SessionLoggerLike,
): Promise<void> {
  const absDir = resolve(featuresDir);
  const existing = await listFeatureFiles(absDir);
  if (existing.length > 0) {
    const overwrite = await ui.ask(OVERWRITE_FEATURES_QUESTION, {
      title: 'plan features',
      progress: { answered: 0, total: 1 },
    });
    if (!isYes(overwrite)) {
      await logger?.log('features_overwrite_declined', { path: absDir, existing });
      console.log(theme.warning(`Kept existing features in ${theme.path(absDir)}.`));
      return;
    }
    await Promise.all(existing.map((name) => unlink(join(absDir, name))));
    await logger?.log('features_overwrite_cleared', { path: absDir, removed: existing });
  }

  console.log(theme.dim('Asking the model to propose user-facing features...'));
  const features = await llm.proposeFeatures({ description });
  if (features.length === 0) {
    await logger?.log('features_empty', { path: absDir });
    console.log(theme.warning('LLM returned no features.'));
    return;
  }
  console.log(theme.dim(`Received ${features.length} proposed feature(s). Writing files...`));

  await mkdir(absDir, { recursive: true });
  for (const feature of features) {
    const filePath = join(absDir, `${feature.slug}.md`);
    await writeFile(filePath, renderFeatureFile(feature), 'utf8');
    console.log(theme.bullet(`${feature.slug}.md`));
  }
  const indexPath = join(absDir, 'index.md');
  await writeFile(indexPath, renderFeaturesIndex(features), 'utf8');
  await logger?.log('features_written', {
    path: absDir,
    count: features.length,
    slugs: features.map((feature) => feature.slug),
  });
  console.log(theme.success(`Wrote ${features.length} feature file(s) and index to ${theme.path(absDir)}.`));
}

export async function runFeaturesFlow(
  llm: LlmClient,
  descriptionPath = DEFAULT_PRODUCT_DESCRIPTION_PATH,
  featuresDir = DEFAULT_FEATURES_DIR,
  options: FlowOptions = {},
): Promise<void> {
  const theme = createTheme();
  const ui = createPrompt({ theme, logger: options.logger, tuiStatus: options.tuiStatus });
  const absInput = resolve(descriptionPath);
  try {
    if (!ui.isTui) console.log(theme.banner('Plan features'));
    let description: string;
    try {
      description = await readFile(absInput, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        console.log(theme.warning(`No product description at ${theme.path(absInput)}. Run \`asdf ideate\` first.`));
        await options.logger?.log('features_no_description', { path: absInput });
        return;
      }
      throw error;
    }
    console.log(theme.success(`Found product description at ${theme.path(absInput)} (${description.length} chars).`));
    await generateFeatures(llm, description, featuresDir, ui, theme, options.logger);
  } finally {
    ui.close();
  }
}

export async function runRefineFlow(
  llm: LlmClient,
  path = DEFAULT_PRODUCT_DESCRIPTION_PATH,
  options: FlowOptions = {},
): Promise<void> {
  const theme = createTheme();
  const abs = resolve(path);
  const description = await readFile(abs, 'utf8');
  const gaps = await llm.reviewDescription({ description });

  if (gaps.length === 0) {
    await options.logger?.log('refine_result', { path: abs, gaps: [] });
    console.log(theme.success('No critical holes/conflicts found.'));
    return;
  }

  await options.logger?.log('refine_result', { path: abs, gaps });
  console.log(theme.warning('Potential critical holes/conflicts detected:'));
  for (const gap of gaps) {
    console.log(theme.bullet(gap));
  }
}
