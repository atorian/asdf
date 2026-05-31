# Structured Discovery Rounds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace loose follow-up strings with structured, model-led discovery rounds that help users explore uncertain ideas through non-overlapping multiple-choice-plus-free-text questions.

**Architecture:** `LlmClient` will expose a structured `nextDiscoveryRound()` method returning typed questions with choices, branch, rationale, and dependencies. The CLI flow will ask at most five questions per round for at most five rounds, store structured answers, and pass the accumulated decisions back to the provider. OpenRouter will use JSON schema output for structured rounds; the mock provider will return deterministic structured rounds for local tests.

**Tech Stack:** TypeScript, Node.js native test runner, Commander CLI, dotenv, native fetch, existing JSONL session logger.

---

## File Structure

- `src/types.ts`: Define `DiscoveryQuestion`, `DiscoveryAnswer`, `DiscoveryRound`, and update `RequirementState` / `LlmClient`.
- `src/io.ts`: Add numbered-choice prompt helper while preserving scripted mode and `user_answer` logging.
- `src/mockLlm.ts`: Replace `nextQuestions()` with deterministic `nextDiscoveryRound()` and update final markdown generation to group decisions by branch.
- `src/openRouterLlm.ts`: Replace `nextQuestions()` with JSON-schema-backed `nextDiscoveryRound()` and update prompts.
- `src/flow.ts`: Replace the string follow-up loop with a structured five-round discovery loop.
- `test/integration.test.mjs`: Cover flow behavior, five-round limit, choice/free-text handling, and final markdown grouping.
- `test/openrouter.test.mjs`: Cover OpenRouter JSON schema, parsing, and full request/response logging.
- `test/sessionLogger.test.mjs`: Extend logging coverage for rendered structured questions and selected answers if needed.

## Task 1: Define Structured Discovery Types

**Files:**
- Modify: `src/types.ts`
- Test: `test/integration.test.mjs`

- [ ] **Step 1: Write the failing type/API behavior test**

Add this test to `test/integration.test.mjs` after the current mock-model follow-up test:

```js
test('mock model returns structured discovery questions with non-overlapping branches', async () => {
  const llm = new SmallContextMockLlm();
  const round = await llm.nextDiscoveryRound({
    ideaSummary: 'A CLI for product discovery',
    interviewAnswers: [
      { question: 'What is the rough idea?', answer: 'A CLI for product discovery' },
    ],
    discoveryAnswers: [],
    previousRounds: [],
  });

  assert.equal(typeof round.done, 'boolean');
  assert.ok(round.questions.length > 0);
  assert.ok(round.questions.length <= 5);

  const branches = new Set(round.questions.map((question) => question.branch));
  assert.equal(branches.size, round.questions.length);

  for (const question of round.questions) {
    assert.equal(typeof question.id, 'string');
    assert.equal(typeof question.text, 'string');
    assert.equal(typeof question.rationale, 'string');
    assert.ok(Array.isArray(question.dependsOn));
    assert.ok(question.choices.length >= 2);
    assert.ok(question.choices.length <= 5);
  }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
npm run build && npm run test:integration
```

Expected: FAIL because `SmallContextMockLlm.nextDiscoveryRound` is not defined.

- [ ] **Step 3: Update `src/types.ts` with additive discovery types**

Replace `src/types.ts` with this additive version. Keep the old `LlmClient.nextQuestions()` contract until the flow and providers are migrated in Tasks 4 and 5.

```ts
export type RequirementAnswer = {
  question: string;
  answer: string;
};

export type DiscoveryQuestion = {
  id: string;
  text: string;
  rationale: string;
  choices: string[];
  branch: string;
  dependsOn: string[];
};

export type DiscoveryAnswer = {
  questionId: string;
  question: string;
  rationale: string;
  branch: string;
  choices: string[];
  selectedChoice?: string;
  freeText?: string;
};

export type DiscoveryRound = {
  done: boolean;
  questions: DiscoveryQuestion[];
};

export type RequirementState = {
  ideaSummary: string;
  interviewAnswers: RequirementAnswer[];
  refinementRounds: Array<{
    round: number;
    questions: RequirementAnswer[];
  }>;
};

export type LlmClient = {
  nextQuestions(input: {
    ideaSummary: string;
    interviewAnswers: RequirementAnswer[];
    previousRounds: RequirementState['refinementRounds'];
  }): Promise<string[]>;
  finalizeDescription(input: RequirementState): Promise<string>;
  reviewDescription(input: { description: string }): Promise<string[]>;
};
```

- [ ] **Step 4: Run TypeScript and the targeted test**

Run:

```bash
npm run build && npm run test:integration
```

Expected: build passes, then integration fails because `SmallContextMockLlm.nextDiscoveryRound` is not defined.

- [ ] **Step 5: Hold commit until mock support is added**

Do not commit yet. Continue to Task 3, where the failing test becomes green.

## Task 2: Add Choice Prompt Support

**Files:**
- Modify: `src/io.ts`
- Test: `test/integration.test.mjs`

- [ ] **Step 1: Write failing tests for numbered choices and free text**

Add this import to `test/integration.test.mjs`:

```js
import { createPrompt } from '../dist/io.js';
```

Add these tests near the theme test:

```js
test('prompt choice helper accepts a numbered choice', async () => {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(['2']);
  const prompt = createPrompt();

  const answer = await prompt.choose({
    question: 'What should the session produce?',
    rationale: 'This shapes the output document.',
    choices: ['Product description', 'Decision log', 'Feature inventory'],
  });

  prompt.close();
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.deepEqual(answer, {
    selectedChoice: 'Decision log',
    freeText: undefined,
  });
});

test('prompt choice helper accepts free text for every question', async () => {
  process.env.ASDF_SCRIPTED_ANSWERS = JSON.stringify(['A map of product risks']);
  const prompt = createPrompt();

  const answer = await prompt.choose({
    question: 'What should the session produce?',
    rationale: 'This shapes the output document.',
    choices: ['Product description', 'Decision log', 'Feature inventory'],
  });

  prompt.close();
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.deepEqual(answer, {
    selectedChoice: undefined,
    freeText: 'A map of product risks',
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run:

```bash
npm run build && npm run test:integration
```

Expected: FAIL because `prompt.choose` is not defined.

- [ ] **Step 3: Update `src/io.ts`**

Add this type below `PromptOptions`:

```ts
type ChoicePrompt = {
  question: string;
  rationale: string;
  choices: string[];
};

type ChoiceAnswer = {
  selectedChoice?: string;
  freeText?: string;
};
```

Add this helper inside `createPrompt`, after `const theme = options.theme ?? createTheme();`:

```ts
async function recordChoiceAnswer(prompt: ChoicePrompt, raw: string): Promise<ChoiceAnswer> {
  const trimmed = raw.trim();
  const selectedIndex = Number.parseInt(trimmed, 10);
  const selectedChoice = Number.isInteger(selectedIndex) ? prompt.choices[selectedIndex - 1] : undefined;
  const answer = selectedChoice ? { selectedChoice, freeText: undefined } : { selectedChoice: undefined, freeText: trimmed };

  await options.logger?.log('user_choice_answer', {
    question: prompt.question,
    rationale: prompt.rationale,
    choices: prompt.choices,
    rawAnswer: trimmed,
    ...answer,
  });

  return answer;
}

function formatChoicePrompt(prompt: ChoicePrompt): string {
  const choices = prompt.choices.map((choice, index) => `${index + 1}. ${choice}`).join('\n');
  return `${prompt.question}\n${theme.dim(prompt.rationale)}\n${choices}\nOther: type your own answer`;
}
```

In the scripted branch object, add:

```ts
async choose(prompt: ChoicePrompt): Promise<ChoiceAnswer> {
  const value = scripted.answers[scripted.index++];
  if (typeof value !== 'string') {
    throw new Error(`Not enough scripted answers provided. Missing answer for: ${prompt.question}`);
  }
  return recordChoiceAnswer(prompt, value);
},
```

In the interactive branch object, add:

```ts
async choose(prompt: ChoicePrompt): Promise<ChoiceAnswer> {
  const value = await rl.question(`${formatChoicePrompt(prompt)}\n${theme.promptMarker()}`);
  return recordChoiceAnswer(prompt, value);
},
```

- [ ] **Step 4: Run tests**

Run:

```bash
npm run build && node --test --test-name-pattern "prompt choice helper" test/integration.test.mjs
```

Expected: PASS for the new choice helper tests. The full integration suite still has the intentional failing structured mock test until Task 3.

- [ ] **Step 5: Commit**

```bash
git add src/io.ts test/integration.test.mjs
git commit -m "feat: add choice prompt support"
```

## Task 3: Convert the Mock Provider

**Files:**
- Modify: `src/mockLlm.ts`
- Test: `test/integration.test.mjs`

- [ ] **Step 1: Replace `src/mockLlm.ts` with structured behavior**

Use this implementation:

```ts
import type { DiscoveryAnswer, DiscoveryRound, LlmClient, RequirementAnswer, RequirementState } from './types.js';

function hasAnswerForBranch(answers: DiscoveryAnswer[], branch: string): boolean {
  return answers.some((answer) => answer.branch === branch);
}

function resolvedText(answer: DiscoveryAnswer): string {
  return answer.freeText || answer.selectedChoice || '';
}

export class SmallContextMockLlm implements LlmClient {
  async nextDiscoveryRound(input: {
    ideaSummary: string;
    interviewAnswers: RequirementAnswer[];
    discoveryAnswers: DiscoveryAnswer[];
    previousRounds: DiscoveryRound[];
  }): Promise<DiscoveryRound> {
    if (input.previousRounds.length >= 5) return { done: true, questions: [] };

    const questions = [
      {
        id: 'primary-user',
        text: 'Who is the primary person exploring this idea first?',
        rationale: 'The first user branch shapes workflow, language, and output format.',
        choices: ['Founder', 'Product manager', 'Engineer', 'Designer', 'Team lead'],
        branch: 'user/context',
        dependsOn: [],
      },
      {
        id: 'first-output',
        text: 'What artifact should the ideation session help produce first?',
        rationale: 'The output artifact determines what the final markdown should emphasize.',
        choices: ['Product description', 'Decision log', 'Feature inventory', 'Risk map', 'User journey'],
        branch: 'output artifact',
        dependsOn: [],
      },
      {
        id: 'usage-moment',
        text: 'When would someone naturally start using this tool?',
        rationale: 'The entry moment uncovers the most important workflow assumptions.',
        choices: ['When an idea is vague', 'Before writing a spec', 'Before talking to users', 'After collecting notes', 'During team planning'],
        branch: 'workflow',
        dependsOn: ['primary-user'],
      },
      {
        id: 'storage-expectation',
        text: 'Should I assume outputs are stored as local markdown files?',
        rationale: 'The current app already writes markdown locally, so this likely fits but should be confirmed.',
        choices: ['Yes', 'No'],
        branch: 'persistence',
        dependsOn: ['first-output'],
      },
      {
        id: 'collaboration-shape',
        text: 'How collaborative should early ideation feel?',
        rationale: 'Collaboration affects whether the document should capture individual reasoning or team decisions.',
        choices: ['Solo exploration', 'Async review', 'Live team session', 'Advisor interview', 'Not sure yet'],
        branch: 'collaboration',
        dependsOn: ['usage-moment'],
      },
    ].filter((question) => !hasAnswerForBranch(input.discoveryAnswers, question.branch));

    return {
      done: questions.length === 0,
      questions: questions.slice(0, 5),
    };
  }

  async finalizeDescription(input: RequirementState): Promise<string> {
    const decisionsByBranch = input.discoveryAnswers.reduce<Record<string, DiscoveryAnswer[]>>((acc, answer) => {
      acc[answer.branch] = [...(acc[answer.branch] ?? []), answer];
      return acc;
    }, {});

    const decisionSections = Object.entries(decisionsByBranch).flatMap(([branch, answers]) => [
      `### ${branch}`,
      ...answers.map((answer) => `- **${answer.question}** ${resolvedText(answer)}`),
      '',
    ]);

    return [
      '# Product Description',
      '',
      '## Initial Idea',
      input.ideaSummary,
      '',
      '## Interview',
      ...input.interviewAnswers.map((a) => `- **${a.question}** ${a.answer}`),
      '',
      '## Resolved Decisions',
      ...(decisionSections.length > 0 ? decisionSections : ['No structured decisions were captured.', '']),
      '## Outcome',
      'The idea is captured with enough structured discovery context for later planning.',
    ].join('\n');
  }

  async reviewDescription(input: { description: string }): Promise<string[]> {
    const text = input.description.toLowerCase();
    const gaps: string[] = [];

    if (!(text.includes('concrete example') || text.includes('usage example') || text.includes('use case'))) {
      gaps.push('Missing concrete usage example to ground discovery.');
    }
    if (!(text.includes('before') && text.includes('during') && text.includes('after'))) {
      gaps.push('Missing before/during/after journey details for the example usage.');
    }
    if (!text.includes('user')) gaps.push('Primary user definition appears missing or too vague.');

    return gaps;
  }
}
```

- [ ] **Step 2: Run integration tests**

Run:

```bash
npm run build && npm run test:integration
```

Expected: tests that still call `nextQuestions()` fail. Update those tests in the next step.

- [ ] **Step 3: Update old mock question test**

Replace the old test named `mock model follow-up questions discover usage instead of asking for MVP or out-of-scope` with:

```js
test('mock model discovery questions explore distinct decision branches', async () => {
  const llm = new SmallContextMockLlm();
  const round = await llm.nextDiscoveryRound({
    ideaSummary: 'A CLI for product discovery',
    interviewAnswers: [
      { question: 'What is the rough idea?', answer: 'A CLI for product discovery' },
    ],
    discoveryAnswers: [],
    previousRounds: [],
  });

  assert.equal(round.done, false);
  assert.ok(round.questions.length <= 5);
  assert.ok(round.questions.some((q) => q.branch === 'workflow'));
  assert.ok(round.questions.some((q) => q.choices.includes('Yes') && q.choices.includes('No')));
  assert.ok(!round.questions.some((q) => /\bMVP\b|smallest useful version|out of scope/i.test(q.text)));
});
```

- [ ] **Step 4: Run integration tests again**

Before running, update the first ideation test assertions from:

```js
assert.match(content, /## Refinement Rounds/);
assert.match(content, /concrete example/i);
assert.match(content, /other ideas/i);
```

to:

```js
assert.match(content, /## Resolved Decisions/);
assert.match(content, /### user\/context|### output artifact|### workflow/);
assert.match(content, /Product description|Decision log|Feature inventory|Risk map|User journey/);
```

Keep these assertions:

```js
assert.doesNotMatch(content, /\bMVP\b|smallest useful version/i);
assert.doesNotMatch(content, /out of scope/i);
```

In the continuation test, update:

```js
assert.match(content, /## Refinement Update/);
```

to:

```js
assert.match(content, /## Resolved Decisions|## Discovery Update/);
```

Run:

```bash
npm run build && npm run test:integration
```

Expected: build failures now point to `src/flow.ts` and `src/openRouterLlm.ts`, which still use the old API.

- [ ] **Step 5: Hold commit until the flow and OpenRouter compile**

Do not commit after this task if `npm run build` still fails. The interface replacement is complete only after `src/flow.ts` and `src/openRouterLlm.ts` are migrated. Keep the changes unstaged or staged locally and continue to Task 4.

## Task 4: Replace the Ideation Flow Loop

**Files:**
- Modify: `src/flow.ts`
- Test: `test/integration.test.mjs`

- [ ] **Step 1: Write flow tests for choice, free text, and five-round limit**

Add this helper class to `test/integration.test.mjs`:

```js
class FiveRoundLlm {
  constructor() {
    this.calls = 0;
  }

  async nextDiscoveryRound() {
    this.calls += 1;
    return {
      done: false,
      questions: [
        {
          id: `round-${this.calls}`,
          text: `Question ${this.calls}`,
          rationale: 'Each round should ask one question.',
          choices: ['Choice A', 'Choice B'],
          branch: `branch-${this.calls}`,
          dependsOn: [],
        },
      ],
    };
  }

  async finalizeDescription(input) {
    return JSON.stringify({
      discoveryAnswerCount: input.discoveryAnswers.length,
      branches: input.discoveryAnswers.map((answer) => answer.branch),
    });
  }

  async reviewDescription() {
    return [];
  }
}
```

Add these tests:

```js
test('ideation flow stores selected choices and free text discovery answers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const output = join(dir, 'product-description.md');

  withScriptedAnswers([
    'A CLI that helps explore product ideas.',
    '1',
    'A custom artifact focused on risks',
  ]);

  await runIdeationFlow(new SmallContextMockLlm(), output);
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  const content = await readFile(output, 'utf8');
  assert.match(content, /Founder|Product manager|Engineer|Designer|Team lead/);
  assert.match(content, /A custom artifact focused on risks/);
});

test('ideation flow stops after five structured discovery rounds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-int-'));
  const output = join(dir, 'product-description.md');
  const llm = new FiveRoundLlm();

  withScriptedAnswers([
    'A CLI that helps explore product ideas.',
    '1',
    '1',
    '1',
    '1',
    '1',
  ]);

  await runIdeationFlow(llm, output);
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.equal(llm.calls, 5);
  const content = await readFile(output, 'utf8');
  assert.match(content, /discoveryAnswerCount":5/);
});
```

- [ ] **Step 2: Run tests to verify failure**

Run:

```bash
npm run build && npm run test:integration
```

Expected: FAIL because `runIdeationFlow` still calls `nextQuestions()` and uses `refinementRounds`.

- [ ] **Step 3: Replace follow-up loop in `src/flow.ts`**

Change imports:

```ts
import type { DiscoveryAnswer, DiscoveryQuestion, DiscoveryRound, LlmClient, RequirementAnswer, RequirementState } from './types.js';
```

Add constants after `CONTINUE_QUESTION`:

```ts
const MAX_DISCOVERY_ROUNDS = 5;
const MAX_QUESTIONS_PER_ROUND = 5;
```

Replace `askFollowUpRound` with:

```ts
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

  if (round.done || questions.length === 0) {
    await logger?.log('discovery_stop', {
      reason: round.done ? 'model_done' : 'no_questions',
      round: state.discoveryRounds.length,
    });
    return false;
  }

  console.log(`\n${theme.followUpRound(state.discoveryRounds.length)}`);
  for (const question of questions) {
    const answer = await askDiscoveryQuestion(ui, question);
    state.discoveryAnswers.push(answer);
  }

  return true;
}

async function askDiscoveryQuestion(
  ui: ReturnType<typeof createPrompt>,
  question: DiscoveryQuestion,
): Promise<DiscoveryAnswer> {
  const answer = await ui.choose({
    question: question.text,
    rationale: question.rationale,
    choices: question.choices,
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
```

When creating a new `RequirementState`, include:

```ts
discoveryAnswers: [],
discoveryRounds: [],
refinementRounds: [],
```

Replace the `while (round <= 3)` block with:

```ts
let round = 1;
while (round <= MAX_DISCOVERY_ROUNDS) {
  const shouldContinue = await askDiscoveryRound(llm, ui, theme, state, options.logger);
  if (!shouldContinue) break;
  round += 1;
}

if (round > MAX_DISCOVERY_ROUNDS) {
  await options.logger?.log('discovery_stop', {
    reason: 'max_rounds',
    round: MAX_DISCOVERY_ROUNDS,
  });
}
```

Update the continuation branch state in the same way. After the `Got a new idea, change, or example to add?` answer is stored as an initial interview answer, run the same five-round loop:

```ts
let round = 1;
while (round <= MAX_DISCOVERY_ROUNDS) {
  const shouldContinue = await askDiscoveryRound(llm, ui, theme, state, options.logger);
  if (!shouldContinue) break;
  round += 1;
}
```

For continuation output, append a compact discovery update instead of replacing the existing document:

```ts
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

  return ['## Discovery Update', '', ...sections].join('\n');
}
```

- [ ] **Step 4: Run integration tests**

Run:

```bash
npm run build && npm run test:integration
```

Expected: FAIL in `src/openRouterLlm.ts` because OpenRouter still implements the old provider method. Continue to Task 5 before committing.

- [ ] **Step 5: Hold commit until OpenRouter compiles**

Do not commit after this task if `npm run build` still fails. Continue to Task 5, then commit the provider and flow migration together.

## Task 5: Convert OpenRouter to Structured Rounds

**Files:**
- Modify: `src/openRouterLlm.ts`
- Test: `test/openrouter.test.mjs`

- [ ] **Step 1: Replace OpenRouter tests for structured discovery**

In `test/openrouter.test.mjs`, replace question assertions that expect `{ questions: ['...'] }` with:

```js
const structuredRound = {
  done: false,
  questions: [
    {
      id: 'output-artifact',
      text: 'What artifact should the session produce first?',
      rationale: 'This determines the document structure.',
      choices: ['Product description', 'Decision log', 'Risk map'],
      branch: 'output artifact',
      dependsOn: [],
    },
  ],
};
```

Update the fake response body to:

```js
choices: [{ message: { content: JSON.stringify(structuredRound) } }],
usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
```

Update the call:

```js
const round = await llm.nextDiscoveryRound({
  ideaSummary: 'A product discovery CLI',
  interviewAnswers: [{ question: 'What is the rough idea?', answer: 'A product discovery CLI' }],
  discoveryAnswers: [],
  previousRounds: [],
});

assert.deepEqual(round, structuredRound);
```

Update the schema assertion:

```js
assert.equal(request.body.response_format.json_schema.name, 'discovery_round');
```

- [ ] **Step 2: Run OpenRouter tests to verify failure**

Run:

```bash
npm run build && npm run test:openrouter
```

Expected: FAIL because `OpenRouterLlm.nextDiscoveryRound` is not implemented.

- [ ] **Step 3: Update `src/openRouterLlm.ts`**

Replace `DISCOVERY_SYSTEM_PROMPT` with:

```ts
const DISCOVERY_SYSTEM_PROMPT = [
  'You are a product discovery interviewer.',
  'The user is exploring an idea and may not know all requirements yet.',
  'Interview relentlessly until shared understanding emerges.',
  'Walk down the design tree and resolve dependencies one decision at a time.',
  'Ask only non-overlapping questions that reduce critical uncertainty.',
  'Target the middle of decision branches: broad enough to shape downstream design, specific enough to guide choices.',
  'Provide choices that reveal plausible directions and tradeoffs.',
  'Use Yes/No questions for high-confidence guesses.',
  'Do not ask for MVP or out-of-scope decisions during ideation.',
  'Return only the requested JSON format.',
].join(' ');
```

Replace `nextQuestions` with:

```ts
async nextDiscoveryRound(input: {
  ideaSummary: string;
  interviewAnswers: RequirementAnswer[];
  discoveryAnswers: DiscoveryAnswer[];
  previousRounds: DiscoveryRound[];
}): Promise<DiscoveryRound> {
  const body = await this.chatJson('nextDiscoveryRound', [
    { role: 'system', content: DISCOVERY_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        'Generate the next discovery round.',
        'Return 0-5 questions. If enough is known for now, return done=true and questions=[].',
        'Questions in the same round must not overlap.',
        'Do not repeat answered branches unless the new question depends on a previous answer.',
        '',
        `Idea summary:\n${input.ideaSummary}`,
        '',
        `Initial interview answers:\n${stringifyAnswers(input.interviewAnswers) || 'None yet.'}`,
        '',
        `Structured discovery answers:\n${JSON.stringify(input.discoveryAnswers, null, 2)}`,
        '',
        `Previous discovery rounds:\n${JSON.stringify(input.previousRounds, null, 2)}`,
      ].join('\n'),
    },
  ], {
    name: 'discovery_round',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['done', 'questions'],
      properties: {
        done: { type: 'boolean' },
        questions: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'text', 'rationale', 'choices', 'branch', 'dependsOn'],
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              rationale: { type: 'string' },
              choices: {
                type: 'array',
                minItems: 2,
                maxItems: 5,
                items: { type: 'string' },
              },
              branch: { type: 'string' },
              dependsOn: {
                type: 'array',
                items: { type: 'string' },
              },
            },
          },
        },
      },
    },
  });

  return normalizeDiscoveryRound(body);
}
```

Add helper functions near `stringArray`:

```ts
function normalizeDiscoveryRound(value: Record<string, unknown>): DiscoveryRound {
  const questions = Array.isArray(value.questions) ? value.questions : [];
  return {
    done: value.done === true,
    questions: questions.flatMap((question) => normalizeDiscoveryQuestion(question)).slice(0, 5),
  };
}

function normalizeDiscoveryQuestion(value: unknown): DiscoveryQuestion[] {
  if (!value || typeof value !== 'object') return [];
  const question = value as Record<string, unknown>;
  const choices = stringArray(question.choices).slice(0, 5);
  if (
    typeof question.id !== 'string' ||
    typeof question.text !== 'string' ||
    typeof question.rationale !== 'string' ||
    typeof question.branch !== 'string' ||
    choices.length < 2
  ) {
    return [];
  }

  return [{
    id: question.id,
    text: question.text,
    rationale: question.rationale,
    choices,
    branch: question.branch,
    dependsOn: stringArray(question.dependsOn),
  }];
}
```

Update imports:

```ts
import type { DiscoveryAnswer, DiscoveryQuestion, DiscoveryRound, LlmClient, RequirementAnswer, RequirementState } from './types.js';
```

- [ ] **Step 4: Run OpenRouter tests**

Run:

```bash
npm run build && npm run test:openrouter
```

Expected: PASS.

- [ ] **Step 5: Commit the compilable provider and flow migration**

```bash
git add src/types.ts src/mockLlm.ts src/flow.ts src/openRouterLlm.ts test/integration.test.mjs test/openrouter.test.mjs
git commit -m "feat: run structured discovery rounds"
```

## Task 6: Update Finalization and Logging Tests

**Files:**
- Modify: `test/integration.test.mjs`
- Modify: `test/sessionLogger.test.mjs`
- Modify: `src/flow.ts` if log event names need alignment

- [ ] **Step 1: Add logging test for structured discovery answer**

Add this test to `test/sessionLogger.test.mjs`:

```js
test('choice prompt logs selected choice with choices and rationale', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asdf-log-'));
  const logger = new SessionLogger({ directory: dir, sessionId: 'session-3', now: () => '2026-05-27T10:00:00.000Z' });
  withScriptedAnswers(['1']);

  const prompt = createPrompt({ logger });
  const answer = await prompt.choose({
    question: 'What artifact should the session produce?',
    rationale: 'This determines the document shape.',
    choices: ['Product description', 'Decision log'],
  });
  prompt.close();
  delete process.env.ASDF_SCRIPTED_ANSWERS;

  assert.deepEqual(answer, { selectedChoice: 'Product description', freeText: undefined });
  const events = await readJsonl(logger.filePath);
  assert.equal(events[0].type, 'user_choice_answer');
  assert.deepEqual(events[0].data.choices, ['Product description', 'Decision log']);
  assert.equal(events[0].data.selectedChoice, 'Product description');
});
```

- [ ] **Step 2: Add final markdown grouping assertion**

In the test `ideation flow stores selected choices and free text discovery answers`, add:

```js
assert.match(content, /## Resolved Decisions/);
assert.match(content, /### user\/context|### output artifact|### workflow/);
```

- [ ] **Step 3: Run tests to verify failures or gaps**

Run:

```bash
npm run build && npm run test:integration && npm run test:session-logger
```

Expected: FAIL if log event names or final markdown grouping are missing.

- [ ] **Step 4: Align implementation**

If `user_choice_answer` is not logged, update `src/io.ts` exactly as Task 2 specifies.

If final markdown does not include grouped decisions, update `src/mockLlm.ts` `finalizeDescription()` to include:

```ts
'## Resolved Decisions',
...(decisionSections.length > 0 ? decisionSections : ['No structured decisions were captured.', '']),
```

- [ ] **Step 5: Run tests**

Run:

```bash
npm run build && npm run test:integration && npm run test:session-logger
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/io.ts src/mockLlm.ts test/integration.test.mjs test/sessionLogger.test.mjs
git commit -m "test: cover structured discovery logging and markdown"
```

## Task 7: Full Verification

**Files:**
- Modify only files required by failing verification.

- [ ] **Step 1: Run the full suite**

Run:

```bash
npm run build && npm test
```

Expected: all tests pass.

- [ ] **Step 2: Run static search for removed API**

Run:

```bash
rg -n "nextQuestions|refinementRounds|What is explicitly out of scope|smallest useful version|\\bMVP\\b" src test
```

Expected: no `nextQuestions` references. `refinementRounds` may remain only if intentionally preserved for old product-description compatibility; if it remains unused, remove it from `RequirementState` and affected code.

- [ ] **Step 3: If `refinementRounds` is unused, remove it**

Update `src/types.ts` `RequirementState` to:

```ts
export type RequirementState = {
  ideaSummary: string;
  interviewAnswers: RequirementAnswer[];
  discoveryAnswers: DiscoveryAnswer[];
  discoveryRounds: DiscoveryRound[];
};
```

Remove `refinementRounds: []` from `src/flow.ts`.

Run:

```bash
npm run build && npm test
```

Expected: all tests pass.

- [ ] **Step 4: Commit cleanup**

```bash
git add src/types.ts src/flow.ts
git commit -m "refactor: remove old refinement round state"
```

- [ ] **Step 5: Final status**

Run:

```bash
git status --short
```

Expected: only unrelated pre-existing/generated files remain. Do not stage `.env`, `node_modules/`, `dist/`, or generated product/session logs.
