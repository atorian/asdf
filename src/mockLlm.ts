import type { DiscoveryAnswer, DiscoveryRound, FeatureBehaviorRef, FeatureSpec, LlmClient, RequirementAnswer, RequirementState, SpecReviewComment, SpecState, TechAnswer, TechOption, TechRound } from './types.js';

function hasAnswerForBranch(answers: DiscoveryAnswer[], branch: string): boolean {
  return answers.some((answer) => answer.branch === branch);
}

function resolvedText(answer: DiscoveryAnswer): string {
  return answer.freeText || answer.selectedChoice || '';
}

async function emitChunks(text: string, onChunk?: (chunk: string) => void): Promise<void> {
  if (!onChunk) return;
  const chunkSize = 64;
  for (let i = 0; i < text.length; i += chunkSize) {
    onChunk(text.slice(i, i + chunkSize));
    // Yield to the event loop so subscribers can render between chunks in real terminals.
    await new Promise((resolve) => setImmediate(resolve));
  }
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
        choices: [
          'When an idea is vague',
          'Before writing a spec',
          'Before talking to users',
          'After collecting notes',
          'During team planning',
        ],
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

  async nextSpecRound(input: {
    feature: FeatureSpec;
    selectedBehavior: FeatureBehaviorRef;
    productDescription: string;
    specAnswers: DiscoveryAnswer[];
    previousRounds: DiscoveryRound[];
  }): Promise<DiscoveryRound> {
    if (input.previousRounds.length >= 3) return { done: true, questions: [] };

    const questions = [
      {
        id: 'spec-architecture',
        text: 'Which architectural shape best fits this feature?',
        rationale: 'The shape determines file layout and module boundaries.',
        choices: ['Single module', 'Multiple modules with one entry point', 'Service with adapters', 'Standalone CLI command'],
        branch: 'architecture',
        dependsOn: [],
      },
      {
        id: 'spec-data',
        text: 'Where does this feature read and write data?',
        rationale: 'Persistence choices affect interfaces, tests, and error handling.',
        choices: ['Local files only', 'In-memory only', 'External service', 'Mix of local and external'],
        branch: 'data',
        dependsOn: [],
      },
      {
        id: 'spec-failure',
        text: 'What is the most important failure mode this feature must handle?',
        rationale: 'Naming the dominant failure mode keeps error handling proportionate.',
        choices: ['Invalid user input', 'External service unavailable', 'Missing prerequisite file', 'Concurrent modification'],
        branch: 'failure',
        dependsOn: ['spec-architecture'],
      },
      {
        id: 'spec-tests',
        text: 'What level of automated test coverage should the spec require?',
        rationale: 'Test depth shapes the implementation plan and acceptance bar.',
        choices: ['Unit tests only', 'Unit + integration tests', 'Unit + integration + acceptance/CLI tests'],
        branch: 'tests',
        dependsOn: [],
      },
    ].filter((question) => !hasAnswerForBranch(input.specAnswers, question.branch));

    return {
      done: questions.length === 0,
      questions: questions.slice(0, 5),
    };
  }

  async finalizeSpec(input: SpecState, options?: { onChunk?: (chunk: string) => void }): Promise<string> {
    const text = this.renderSpec(input);
    await emitChunks(text, options?.onChunk);
    return text;
  }

  async nextTechRound(input: {
    features: FeatureSpec[];
    productDescription: string;
    techAnswers: TechAnswer[];
    previousRounds: TechRound[];
  }): Promise<TechRound> {
    const answeredBranches = new Set(input.techAnswers.map((a) => a.branch));
    const allQuestions: TechRound['questions'] = [
      {
        id: 'tech-language',
        text: 'Which language and runtime should the project use?',
        rationale: 'Language choice locks in tooling, hiring pool, and ecosystem fit.',
        branch: 'language',
        options: [
          {
            name: 'TypeScript on Node.js 22+',
            strengths: 'Static types, fast iteration, huge npm ecosystem, first-class ESM.',
            weaknesses: 'Build step required, runtime/type drift if tsconfig is loose.',
            opportunities: 'Easy reuse if a web UI is added later.',
            threats: 'Type complexity grows; node version churn can break native modules.',
          },
          {
            name: 'Python 3.12',
            strengths: 'Concise, strong stdlib, great for scripts and data work.',
            weaknesses: 'Async story is more awkward, packaging is uneven.',
            opportunities: 'Easy interop with ML / data libraries.',
            threats: 'Performance can become an issue at scale.',
          },
          {
            name: 'Go 1.22',
            strengths: 'Single-binary distribution, fast startup, simple concurrency.',
            weaknesses: 'More boilerplate, smaller LLM-tooling ecosystem.',
            opportunities: 'Easy self-hosted server deployment.',
            threats: 'Less flexible for fast UI/terminal iteration.',
          },
        ],
      },
      {
        id: 'tech-ui',
        text: 'Which terminal UI library should drive interactive screens?',
        rationale: 'UI library shapes interaction patterns and developer productivity.',
        branch: 'ui',
        options: [
          {
            name: 'Ink (React for the terminal)',
            strengths: 'Component model maps to picks/forms; existing code already uses it.',
            weaknesses: 'React mental model in a CLI; alt-screen quirks.',
            opportunities: 'Reusable widgets (pick, ask, review) across commands.',
            threats: 'Performance degrades on very large streamed output.',
          },
          {
            name: 'Plain readline + ANSI',
            strengths: 'Zero dependencies, predictable, scrollback-friendly.',
            weaknesses: 'No widgets; redo of every interactive control manually.',
            opportunities: 'Works in constrained environments (CI, dumb terminals).',
            threats: 'Heavy code to do anything richer than line input.',
          },
        ],
      },
      {
        id: 'tech-storage',
        text: 'Where should the tool persist its own state and outputs?',
        rationale: 'Storage shape drives backup, sharing, and migration.',
        branch: 'storage',
        options: [
          {
            name: 'Local markdown files under docs/',
            strengths: 'Human-readable, git-friendly, no schema migrations.',
            weaknesses: 'Parsing markdown back is brittle; concurrency limits.',
            opportunities: 'Direct review/edit by humans alongside the tool.',
            threats: 'Format drift across versions if structure is informal.',
          },
          {
            name: 'SQLite database',
            strengths: 'Reliable queries, transactions, schema discipline.',
            weaknesses: 'Opaque to humans; needs migrations.',
            opportunities: 'Easy to add joins/reports later.',
            threats: 'Loses the "edit alongside" workflow that markdown enables.',
          },
        ],
      },
      {
        id: 'tech-tests',
        text: 'Which test runner and style should be standard?',
        rationale: 'Test stack constrains what tests are easy to write and how CI is set up.',
        branch: 'tests',
        options: [
          {
            name: 'node:test built-in runner',
            strengths: 'Zero dependencies, fast, already in use.',
            weaknesses: 'Smaller plugin ecosystem than vitest/jest.',
            opportunities: 'Stable across Node upgrades.',
            threats: 'Less rich assertions/mocking out of the box.',
          },
          {
            name: 'Vitest',
            strengths: 'Modern DX, watch mode, snapshots, ESM-first.',
            weaknesses: 'Extra dependency; another config surface.',
            opportunities: 'Easy to share config across packages.',
            threats: 'Coupling test runner to a specific bundler ecosystem.',
          },
        ],
      },
    ];
    const remaining = allQuestions.filter((q) => !answeredBranches.has(q.branch));
    if (input.previousRounds.length >= 3 || remaining.length === 0) {
      return { done: true, questions: [] };
    }
    return { done: false, questions: remaining.slice(0, 2) };
  }

  async writeTechDocuments(input: {
    features: FeatureSpec[];
    productDescription: string;
    techAnswers: TechAnswer[];
  }): Promise<{ stack: string; principles: string }> {
    const byBranch = (branch: string) => input.techAnswers.find((a) => a.branch === branch);
    const formatChoice = (branch: string): string => {
      const answer = byBranch(branch);
      if (!answer) return '(not decided)';
      if (answer.selectedOption) return answer.selectedOption.name;
      return answer.freeText ?? '(custom)';
    };
    const featureCount = input.features.length;
    const stack = [
      '# Stack',
      '',
      `## Language & runtime`,
      `- ${formatChoice('language')}`,
      '',
      '## Terminal UI',
      `- ${formatChoice('ui')}`,
      '',
      '## Storage',
      `- ${formatChoice('storage')}`,
      '',
      '## Testing',
      `- ${formatChoice('tests')}`,
      '',
      `_Covers ${featureCount} feature(s) from the current backlog._`,
      '',
    ].join('\n');

    const rationaleFor = (branch: string): string => {
      const answer = byBranch(branch);
      if (!answer || !answer.selectedOption) return 'Use the decided approach consistently across the codebase.';
      return `Reason: ${answer.selectedOption.strengths} Watch out for: ${answer.selectedOption.weaknesses}`;
    };

    const principles = [
      '# Principles',
      '',
      '## Code organization',
      '- Each module has one clear responsibility; split when a file does two unrelated jobs.',
      '',
      '## Testing',
      `- ${rationaleFor('tests')}`,
      '',
      '## UI',
      `- ${rationaleFor('ui')}`,
      '',
      '## Storage',
      `- ${rationaleFor('storage')}`,
      '',
      '## Workflow',
      '- Build and run the test suite before claiming work is complete.',
      '- Prefer small, isolated commits over large bundled changes.',
      '',
    ].join('\n');

    return { stack, principles };
  }

  async rewriteSpec(
    input: {
      feature: FeatureSpec;
      selectedBehavior: FeatureBehaviorRef;
      previousSpec: string;
      comments: SpecReviewComment[];
    },
    options?: { onChunk?: (chunk: string) => void },
  ): Promise<string> {
    const commentBlock = input.comments.length === 0
      ? 'No reviewer comments were attached.'
      : input.comments.map((c, i) => `${i + 1}. (at offset ${c.position}) ${c.text}`).join('\n');
    const text = [
      `# ${input.feature.title}: behavior ${input.selectedBehavior.index} Spec (revision)`,
      '',
      '## Behavior',
      input.selectedBehavior.text,
      '',
      '## Reviewer comments addressed',
      commentBlock,
      '',
      '## Revised spec',
      input.previousSpec.trim(),
    ].join('\n');
    await emitChunks(text, options?.onChunk);
    return text;
  }

  private renderSpec(input: SpecState): string {
    const decisionsByBranch = input.specAnswers.reduce<Record<string, DiscoveryAnswer[]>>((acc, answer) => {
      acc[answer.branch] = [...(acc[answer.branch] ?? []), answer];
      return acc;
    }, {});

    const decisionSections = Object.entries(decisionsByBranch).flatMap(([branch, answers]) => [
      `### ${branch}`,
      ...answers.map((answer) => `- **${answer.question}** ${resolvedText(answer)}`),
      '',
    ]);

    return [
      `# ${input.feature.title}: behavior ${input.selectedBehavior.index} Spec`,
      '',
      '## Behavior',
      input.selectedBehavior.text,
      '',
      '## Goal',
      input.feature.summary,
      '',
      '## Resolved Design Decisions',
      ...(decisionSections.length > 0 ? decisionSections : ['No structured spec decisions were captured.', '']),
      '## Open Implementation Questions',
      '- Confirm file layout and module boundaries with reviewer before coding.',
      '- Confirm test fixtures and seeding approach for the chosen test level.',
    ].join('\n');
  }

  async proposeFeatures(_input: { description: string }): Promise<FeatureSpec[]> {
    return [
      {
        slug: 'capture-initial-idea',
        title: 'Capture initial idea',
        summary: 'A user can describe a rough product idea and receive a structured product description back.',
        behaviors: [
          'User answers a sequence of guided ideation questions in the terminal.',
          'User sees the resulting product description saved as a markdown file they can open and edit.',
        ],
      },
      {
        slug: 'plan-features',
        title: 'Plan features from idea',
        summary: 'A user can turn an existing product description into a working feature list.',
        behaviors: [
          'User asks the tool to plan features from the current description and sees confirmation that it ran.',
          'User opens per-feature markdown files describing what each feature lets people do.',
        ],
      },
      {
        slug: 'track-progress',
        title: 'Track per-feature progress',
        summary: 'A user can see which feature behaviors are already working and which are still pending.',
        behaviors: [
          'User checks off completed behaviors inside a feature file using markdown checkboxes.',
          'User sees the same completion state reflected in the features index when they reopen it.',
        ],
      },
    ];
  }
}
