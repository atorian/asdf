import { access, mkdir, readdir, unlink, writeFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { DiscoveryAnswer, DiscoveryQuestion, DiscoveryRound, FeatureBehaviorRef, FeatureSpec, LlmClient, RequirementAnswer, RequirementState, SpecState, TechAnswer, TechOption, TechQuestion, TechRound } from './types.js';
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
export const DEFAULT_TECH_DIR = 'docs/tech';

const CONTINUE_QUESTION = 'Got a new idea, change, or example to add?';
const PLAN_FEATURES_QUESTION = 'Generate a feature list now? (y/n)';
const OVERWRITE_FEATURES_QUESTION = 'Features already exist. Overwrite them? (y/n)';
const MAX_DISCOVERY_ROUNDS = 5;
const MAX_SPEC_ROUNDS = 3;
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
  const lines = features.map((feature, index) => `${index + 1}. [ ] [${feature.title}](./${feature.slug}.md) — ${feature.summary}`);
  return `# Features\n\n${lines.join('\n')}\n`;
}

type FeatureIndexEntry = {
  number: number;
  slug: string;
  title: string;
  summary: string;
};

function parseFeaturesIndex(content: string): FeatureIndexEntry[] {
  const entries: FeatureIndexEntry[] = [];
  let legacyNumber = 1;
  for (const raw of content.split('\n')) {
    const line = raw.trimEnd();
    const numbered = line.match(/^(\d+)\.\s*\[[ xX]\]\s*\[([^\]]+)\]\(\.\/([A-Za-z0-9-]+)\.md\)(?:\s*—\s*(.*))?$/);
    if (numbered) {
      entries.push({
        number: Number.parseInt(numbered[1], 10),
        title: numbered[2].trim(),
        slug: numbered[3],
        summary: numbered[4]?.trim() ?? '',
      });
      continue;
    }
    const legacy = line.match(/^-\s*\[[ xX]\]\s*\[([^\]]+)\]\(\.\/([A-Za-z0-9-]+)\.md\)(?:\s*—\s*(.*))?$/);
    if (legacy) {
      entries.push({
        number: legacyNumber++,
        title: legacy[1].trim(),
        slug: legacy[2],
        summary: legacy[3]?.trim() ?? '',
      });
    }
  }
  return entries;
}

async function readFeaturesIndex(featuresDir: string): Promise<FeatureIndexEntry[]> {
  try {
    const content = await readFile(join(featuresDir, 'index.md'), 'utf8');
    return parseFeaturesIndex(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function specFilePath(featuresDir: string, slug: string, behaviorIndex: number): string {
  return join(featuresDir, `${slug}-spec-${behaviorIndex}.md`);
}

async function loadFeatureFromIndexEntry(entry: FeatureIndexEntry, featuresDir: string): Promise<FeatureSpec | null> {
  try {
    const content = await readFile(join(featuresDir, `${entry.slug}.md`), 'utf8');
    return parseFeatureFile(entry.slug, content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function pendingBehaviors(feature: FeatureSpec, featuresDir: string): Promise<FeatureBehaviorRef[]> {
  const pending: FeatureBehaviorRef[] = [];
  for (let i = 0; i < feature.behaviors.length; i += 1) {
    const index = i + 1;
    if (!(await fileExists(specFilePath(featuresDir, feature.slug, index)))) {
      pending.push({ index, text: feature.behaviors[i] });
    }
  }
  return pending;
}

async function unfinishedEntries(entries: FeatureIndexEntry[], featuresDir: string): Promise<FeatureIndexEntry[]> {
  const unfinished: FeatureIndexEntry[] = [];
  for (const entry of entries) {
    const feature = await loadFeatureFromIndexEntry(entry, featuresDir);
    if (!feature || feature.behaviors.length === 0) continue;
    const pending = await pendingBehaviors(feature, featuresDir);
    if (pending.length > 0) unfinished.push(entry);
  }
  return unfinished;
}

async function resolveBehaviorSelection(
  feature: FeatureSpec,
  featuresDir: string,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  logger?: SessionLoggerLike,
): Promise<FeatureBehaviorRef | null> {
  const pending = await pendingBehaviors(feature, featuresDir);
  if (pending.length === 0) {
    console.log(theme.success(`All ${feature.behaviors.length} behavior(s) of "${feature.title}" already have specs.`));
    await logger?.log('plan_all_behaviors_specced', { slug: feature.slug });
    return null;
  }

  const choices = pending.map((entry) => `${entry.index}. ${entry.text}`);
  const picked = await ui.pick({
    question: `Which behavior of "${feature.title}" do you want to spec?`,
    rationale: 'Use ↑/↓ to navigate, Enter to select, Esc to cancel.',
    choices,
  }, {
    title: 'plan behavior',
    progress: { answered: 0, total: 1 },
  });

  if (!picked) {
    console.log(theme.dim('Cancelled.'));
    return null;
  }
  return pending[picked.index];
}

async function resolveFeatureSelection(
  arg: string | undefined,
  featuresDir: string,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  logger?: SessionLoggerLike,
): Promise<string | null> {
  const entries = await readFeaturesIndex(featuresDir);

  const resolveValue = (value: string): string | null => {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number.parseInt(trimmed, 10);
      const entry = entries.find((e) => e.number === num);
      if (!entry) {
        console.log(theme.warning(`No feature numbered ${num} in features index.`));
        return null;
      }
      return entry.slug;
    }
    return trimmed;
  };

  if (arg !== undefined && arg.trim() !== '') {
    return resolveValue(arg);
  }

  if (entries.length === 0) {
    console.log(theme.warning(`No features index at ${theme.path(join(featuresDir, 'index.md'))}. Run \`asdf features\` first.`));
    await logger?.log('plan_no_features_index', { path: featuresDir });
    return null;
  }

  const unfinished = await unfinishedEntries(entries, featuresDir);
  if (unfinished.length === 0) {
    console.log(theme.success('All features already have specs.'));
    await logger?.log('plan_all_specced', {});
    return null;
  }

  const choices = unfinished.map((entry) => `${entry.number}. ${entry.title}`);
  const picked = await ui.pick({
    question: 'Which feature do you want to plan?',
    rationale: 'Use ↑/↓ to navigate, Enter to select, Esc to cancel.',
    choices,
  }, {
    title: 'plan spec',
    progress: { answered: 0, total: 1 },
  });

  if (!picked) {
    console.log(theme.dim('Cancelled.'));
    return null;
  }
  return unfinished[picked.index].slug;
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

function parseFeatureFile(slug: string, content: string): FeatureSpec {
  const lines = content.split('\n');
  let title = slug;
  const summaryLines: string[] = [];
  const behaviors: string[] = [];

  let section: 'preamble' | 'summary' | 'behaviors' = 'preamble';
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (section === 'preamble') {
      if (line.startsWith('# ')) {
        title = line.slice(2).trim();
        section = 'summary';
      }
      continue;
    }
    if (line.startsWith('## ')) {
      section = /^##\s+behaviors\b/i.test(line) ? 'behaviors' : 'summary';
      if (section === 'summary') summaryLines.push('');
      continue;
    }
    if (section === 'summary') {
      summaryLines.push(line);
      continue;
    }
    if (section === 'behaviors') {
      const match = line.match(/^-\s*\[[ xX]\]\s*(.+)$/);
      if (match) behaviors.push(match[1].trim());
    }
  }

  const summary = summaryLines.join('\n').trim();
  return { slug, title, summary, behaviors };
}

async function askSpecRound(
  llm: LlmClient,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  state: SpecState,
  logger?: SessionLoggerLike,
): Promise<boolean> {
  const roundNumber = state.specRounds.length + 1;
  if (!ui.isTui) console.log(theme.dim(`Asking the model for spec questions (round ${roundNumber})...`));
  const round = await llm.nextSpecRound({
    feature: state.feature,
    selectedBehavior: state.selectedBehavior,
    productDescription: state.productDescription,
    specAnswers: state.specAnswers,
    previousRounds: state.specRounds,
  });

  const questions = round.questions.slice(0, MAX_QUESTIONS_PER_ROUND);
  const storedRound: DiscoveryRound = { done: round.done, questions };
  state.specRounds.push(storedRound);

  await logger?.log('spec_round', {
    round: state.specRounds.length,
    done: storedRound.done,
    questions,
  });

  if (storedRound.done || questions.length === 0) {
    await logger?.log('spec_stop', {
      reason: storedRound.done ? 'model_done' : 'no_questions',
      round: state.specRounds.length,
    });
    if (state.specRounds.length === 1 && !ui.isTui) {
      console.log(theme.warning('Model returned no spec questions on the first round; writing spec directly.'));
    }
    return false;
  }

  if (!ui.isTui) console.log(`\n${theme.followUpRound(state.specRounds.length)}`);
  for (const [index, question] of questions.entries()) {
    const answer = await askSpecQuestion(ui, question, {
      answered: index,
      total: questions.length,
    });
    state.specAnswers.push(answer);
  }

  return true;
}

const OTHER_CHOICE_LABEL = 'Other (type a custom answer)';

async function askSpecQuestion(
  ui: ReturnType<typeof createPrompt>,
  question: DiscoveryQuestion,
  progress: { answered: number; total: number },
): Promise<DiscoveryAnswer> {
  const otherIndex = question.choices.length;
  const choicesWithOther = [...question.choices, OTHER_CHOICE_LABEL];
  const picked = await ui.pick({
    question: question.text,
    rationale: `${question.rationale} (↑/↓ to navigate, Enter to confirm, last option lets you type a custom answer)`,
    choices: choicesWithOther,
  }, {
    title: 'spec',
    progress,
  });

  if (!picked) {
    throw new Error(`Cancelled spec question: ${question.text}`);
  }

  if (picked.index === otherIndex) {
    const freeText = await ui.ask(`Custom answer for: ${question.text}`, {
      title: 'spec',
      progress,
    });
    const trimmed = freeText.trim();
    if (trimmed.length === 0) {
      throw new Error(`Empty custom answer for spec question: ${question.text}`);
    }
    return {
      questionId: question.id,
      question: question.text,
      rationale: question.rationale,
      branch: question.branch,
      choices: question.choices,
      selectedChoice: undefined,
      freeText: trimmed,
    };
  }

  return {
    questionId: question.id,
    question: question.text,
    rationale: question.rationale,
    branch: question.branch,
    choices: question.choices,
    selectedChoice: picked.choice,
    freeText: undefined,
  };
}

async function runSpecLoop(
  llm: LlmClient,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  state: SpecState,
  logger?: SessionLoggerLike,
): Promise<void> {
  let round = 1;
  while (round <= MAX_SPEC_ROUNDS) {
    const shouldContinue = await askSpecRound(llm, ui, theme, state, logger);
    if (!shouldContinue) return;
    round += 1;
  }

  await logger?.log('spec_stop', {
    reason: 'max_rounds',
    round: MAX_SPEC_ROUNDS,
  });
}

export async function runPlanFlow(
  llm: LlmClient,
  featureArg: string | undefined,
  featuresDir = DEFAULT_FEATURES_DIR,
  descriptionPath = DEFAULT_PRODUCT_DESCRIPTION_PATH,
  options: FlowOptions = {},
): Promise<void> {
  const theme = createTheme();
  const ui = createPrompt({ theme, logger: options.logger, tuiStatus: options.tuiStatus });
  try {
    if (!ui.isTui) console.log(theme.banner('Plan feature'));

    const featureSlug = await resolveFeatureSelection(featureArg, featuresDir, ui, theme, options.logger);
    if (!featureSlug) return;

    const featurePath = resolve(join(featuresDir, `${featureSlug}.md`));

    let featureContent: string;
    try {
      featureContent = await readFile(featurePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        console.log(theme.warning(`No feature file at ${theme.path(featurePath)}. Run \`asdf features\` first.`));
        await options.logger?.log('plan_no_feature', { path: featurePath });
        return;
      }
      throw error;
    }
    const feature = parseFeatureFile(featureSlug, featureContent);
    if (feature.behaviors.length === 0) {
      console.log(theme.warning(`Feature file at ${theme.path(featurePath)} has no behaviors. Add some before planning.`));
      await options.logger?.log('plan_empty_feature', { path: featurePath });
      return;
    }
    console.log(theme.success(`Found feature "${feature.title}" with ${feature.behaviors.length} behavior(s).`));

    const selectedBehavior = await resolveBehaviorSelection(feature, featuresDir, ui, theme, options.logger);
    if (!selectedBehavior) return;
    console.log(theme.success(`Planning behavior ${selectedBehavior.index}: ${selectedBehavior.text}`));
    const specPath = resolve(specFilePath(featuresDir, featureSlug, selectedBehavior.index));

    let productDescription = '';
    try {
      productDescription = await readFile(resolve(descriptionPath), 'utf8');
      console.log(theme.dim(`Loaded product description from ${descriptionPath} for context.`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const state: SpecState = {
      feature,
      selectedBehavior,
      productDescription,
      specAnswers: [],
      specRounds: [],
    };

    await runSpecLoop(llm, ui, theme, state, options.logger);

    console.log(theme.dim('Streaming the technical spec...'));
    const outcome = await ui.reviewSpec({
      title: `plan ${featureSlug} #${selectedBehavior.index}`,
      generate: (onChunk) => llm.finalizeSpec(state, { onChunk }),
      rewrite: ({ previousSpec, comments }, onChunk) => llm.rewriteSpec({
        feature: state.feature,
        selectedBehavior: state.selectedBehavior,
        previousSpec,
        comments,
      }, { onChunk }),
      onProgress: (message) => console.log(theme.dim(message)),
    });

    if (outcome.kind === 'cancel') {
      await options.logger?.log('spec_cancelled', { path: specPath });
      console.log(theme.warning('Spec review cancelled. Nothing was saved.'));
      return;
    }

    await mkdir(dirname(specPath), { recursive: true });
    await writeFile(specPath, outcome.spec, 'utf8');
    await options.logger?.log('spec_saved', { path: specPath });
    console.log(theme.success(`Saved spec to ${theme.path(specPath)}.`));
  } finally {
    ui.close();
  }
}

async function loadAllFeatures(featuresDir: string): Promise<FeatureSpec[]> {
  const entries = await readFeaturesIndex(featuresDir);
  if (entries.length > 0) {
    const features: FeatureSpec[] = [];
    for (const entry of entries) {
      const feature = await loadFeatureFromIndexEntry(entry, featuresDir);
      if (feature) features.push(feature);
    }
    return features;
  }
  // No index — scan directory for feature files.
  let names: string[] = [];
  try {
    names = await readdir(featuresDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const features: FeatureSpec[] = [];
  for (const name of names) {
    if (!name.endsWith('.md') || name === 'index.md' || /-spec(-\d+)?\.md$/.test(name)) continue;
    const slug = name.slice(0, -3);
    try {
      const content = await readFile(join(featuresDir, name), 'utf8');
      features.push(parseFeatureFile(slug, content));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return features;
}

const MAX_TECH_ROUNDS = 4;

function renderTechChoice(option: TechOption): string {
  return [
    option.name,
    `  + Strengths: ${option.strengths}`,
    `  - Weaknesses: ${option.weaknesses}`,
    `  ↗ Opportunities: ${option.opportunities}`,
    `  ! Threats: ${option.threats}`,
  ].join('\n');
}

async function askTechQuestion(
  ui: ReturnType<typeof createPrompt>,
  question: TechQuestion,
  progress: { answered: number; total: number },
): Promise<TechAnswer> {
  const otherIndex = question.options.length;
  const choices = [...question.options.map(renderTechChoice), 'Other (type a custom answer)'];
  const picked = await ui.pick({
    question: question.text,
    rationale: `${question.rationale} (↑/↓ navigate, Enter confirm, last option lets you type a custom answer)`,
    choices,
  }, {
    title: 'tech',
    progress,
  });

  if (!picked) {
    throw new Error(`Cancelled tech question: ${question.text}`);
  }

  if (picked.index === otherIndex) {
    const freeText = await ui.ask(`Custom answer for: ${question.text}`, {
      title: 'tech',
      progress,
    });
    const trimmed = freeText.trim();
    if (trimmed.length === 0) {
      throw new Error(`Empty custom answer for tech question: ${question.text}`);
    }
    return {
      questionId: question.id,
      question: question.text,
      branch: question.branch,
      freeText: trimmed,
    };
  }

  return {
    questionId: question.id,
    question: question.text,
    branch: question.branch,
    selectedOption: question.options[picked.index],
  };
}

async function runTechDiscovery(
  llm: LlmClient,
  ui: ReturnType<typeof createPrompt>,
  theme: ReturnType<typeof createTheme>,
  features: FeatureSpec[],
  productDescription: string,
  logger?: SessionLoggerLike,
): Promise<TechAnswer[]> {
  const techAnswers: TechAnswer[] = [];
  const previousRounds: TechRound[] = [];
  for (let roundNumber = 1; roundNumber <= MAX_TECH_ROUNDS; roundNumber += 1) {
    if (!ui.isTui) console.log(theme.dim(`Asking the model for tech questions (round ${roundNumber})...`));
    const round = await llm.nextTechRound({ features, productDescription, techAnswers, previousRounds });
    previousRounds.push(round);
    await logger?.log('tech_round', { round: roundNumber, done: round.done, questions: round.questions });

    if (round.done || round.questions.length === 0) {
      await logger?.log('tech_stop', { reason: round.done ? 'model_done' : 'no_questions', round: roundNumber });
      return techAnswers;
    }

    if (!ui.isTui) console.log(`\n${theme.followUpRound(roundNumber)}`);
    for (const [index, question] of round.questions.entries()) {
      const answer = await askTechQuestion(ui, question, { answered: index, total: round.questions.length });
      techAnswers.push(answer);
    }
  }
  await logger?.log('tech_stop', { reason: 'max_rounds', round: MAX_TECH_ROUNDS });
  return techAnswers;
}

export async function runTechFlow(
  llm: LlmClient,
  featuresDir = DEFAULT_FEATURES_DIR,
  descriptionPath = DEFAULT_PRODUCT_DESCRIPTION_PATH,
  techDir = DEFAULT_TECH_DIR,
  options: FlowOptions = {},
): Promise<void> {
  const theme = createTheme();
  const ui = createPrompt({ theme, logger: options.logger, tuiStatus: options.tuiStatus });
  try {
    if (!ui.isTui) console.log(theme.banner('Tech stack + principles'));

    const features = await loadAllFeatures(featuresDir);
    console.log(theme.success(`Loaded ${features.length} feature(s) from ${theme.path(featuresDir)}.`));

    let productDescription = '';
    try {
      productDescription = await readFile(resolve(descriptionPath), 'utf8');
      console.log(theme.dim(`Loaded product description from ${descriptionPath} for context.`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    if (features.length === 0 && productDescription === '') {
      console.log(theme.warning('No features or product description found. Run `asdf ideate` and `asdf features` first for better suggestions.'));
    }

    const techAnswers = await runTechDiscovery(llm, ui, theme, features, productDescription, options.logger);

    console.log(theme.dim('Writing stack and principles from your selections...'));
    const { stack, principles } = await llm.writeTechDocuments({ features, productDescription, techAnswers });

    const absTechDir = resolve(techDir);
    await mkdir(absTechDir, { recursive: true });
    const stackPath = join(absTechDir, 'stack.md');
    const principlesPath = join(absTechDir, 'principles.md');
    await writeFile(stackPath, stack.endsWith('\n') ? stack : `${stack}\n`, 'utf8');
    await writeFile(principlesPath, principles.endsWith('\n') ? principles : `${principles}\n`, 'utf8');
    await options.logger?.log('tech_saved', { paths: [stackPath, principlesPath] });
    console.log(theme.success(`Saved ${theme.path(stackPath)}.`));
    console.log(theme.success(`Saved ${theme.path(principlesPath)}.`));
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
