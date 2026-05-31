import type {
  DiscoveryAnswer,
  DiscoveryQuestion,
  DiscoveryRound,
  FeatureBehaviorRef,
  FeatureSpec,
  LlmClient,
  RequirementAnswer,
  RequirementState,
  SpecReviewComment,
  SpecState,
  TechAnswer,
  TechOption,
  TechRound,
} from './types.js';
import type { SessionLoggerLike } from './sessionLogger.js';
import { TokenUsageTracker } from './tokenUsage.js';

type ChatMessage = {
  role: 'system' | 'user';
  content: string;
};

type JsonSchema = {
  name: string;
  schema: object;
};

type OpenRouterChoice = {
  message?: {
    content?: unknown;
  };
};

type OpenRouterResponse = {
  choices?: OpenRouterChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: {
    message?: string;
  };
};

export type OpenRouterConfig = {
  apiKey: string;
  model: string;
  baseUrl?: string;
  usageTracker?: TokenUsageTracker;
  logger?: SessionLoggerLike;
  fetchImpl?: typeof fetch;
};

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_MODEL = 'openai/gpt-4o-mini';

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
  'Return only the requested format.',
].join(' ');

const TECH_SYSTEM_PROMPT = [
  'You are a pragmatic principal engineer choosing a tech stack and engineering principles for a SOURCE CODE REPOSITORY.',
  'Scope is strictly the codebase: which languages/libraries to use, and how the developer writes, tests, structures, reviews, and ships THE APP\'S OWN SOURCE CODE.',
  'Out of scope: the product\'s features, the end-user\'s workflows, the product\'s domain concepts, business rules, release-readiness rules, or anything a user of the product would experience.',
  'The product description and features are context for guessing scale/complexity — never copy product-domain concepts (e.g. "story map", "release readiness", "code-owner reviews") into principles. Principles are about HOW THIS CODEBASE IS BUILT, not what the product does.',
  'Commit to one opinionated, coherent stack. Avoid laundry lists; pick one option per decision and justify it briefly.',
  'Principles are non-obvious engineering rules — preferences and tradeoffs the team will obey while writing source code. Skip generic platitudes.',
  'When the user provides comments, treat them as authoritative: change choices to comply.',
  'Return only the requested markdown.',
].join(' ');

const SPEC_SYSTEM_PROMPT = [
  'You are a senior software engineer producing a technical design spec for a single feature.',
  'You already know the user-facing behaviors. Focus on how the feature is built: architecture, module boundaries, data flow, file layout, dependencies, failure modes, and tests.',
  'Interview the engineer one structured decision at a time. Walk down the design tree, resolving dependencies before details.',
  'Avoid product/business questions and MVP scoping — that is already decided.',
  'Ask only non-overlapping questions that reduce critical technical uncertainty.',
  'Provide choices that reveal plausible technical directions and tradeoffs. Use Yes/No questions for high-confidence guesses.',
  'When writing the final spec, follow DRY and YAGNI; keep units small and well-bounded; describe components, their responsibilities, and how they are tested.',
  'Return only the requested format.',
].join(' ');

function stringifyAnswers(answers: RequirementAnswer[]): string {
  return answers.map((answer) => `- ${answer.question}\n  ${answer.answer}`).join('\n');
}

function contentToString(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) return String(part.text);
        return '';
      })
      .join('');
  }
  return '';
}

function parseJsonObject(content: string): Record<string, unknown> {
  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error(`OpenRouter response was not valid JSON: ${content}`);
    return JSON.parse(match[0]) as Record<string, unknown>;
  }
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function normalizeDiscoveryRound(value: Record<string, unknown>): DiscoveryRound {
  const questions = Array.isArray(value.questions) ? value.questions : [];
  return {
    done: value.done === true,
    questions: questions.flatMap((question) => normalizeDiscoveryQuestion(question)).slice(0, 5),
  };
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function normalizeFeatures(value: Record<string, unknown>): FeatureSpec[] {
  const features = Array.isArray(value.features) ? value.features : [];
  const seen = new Set<string>();
  const result: FeatureSpec[] = [];
  for (const candidate of features) {
    if (!candidate || typeof candidate !== 'object') continue;
    const f = candidate as Record<string, unknown>;
    if (typeof f.title !== 'string' || typeof f.summary !== 'string') continue;
    const behaviors = stringArray(f.behaviors);
    if (behaviors.length === 0) continue;
    const rawSlug = typeof f.slug === 'string' && f.slug.trim().length > 0 ? f.slug : f.title;
    let slug = slugify(rawSlug);
    if (!slug) continue;
    let suffix = 2;
    while (seen.has(slug)) {
      slug = `${slugify(rawSlug)}-${suffix++}`;
    }
    seen.add(slug);
    result.push({ slug, title: f.title.trim(), summary: f.summary.trim(), behaviors });
  }
  return result;
}

function normalizeTechOption(value: unknown): TechOption | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.name !== 'string') return null;
  const fields = ['strengths', 'weaknesses', 'opportunities', 'threats'] as const;
  for (const f of fields) {
    if (typeof v[f] !== 'string') return null;
  }
  return {
    name: v.name.trim(),
    strengths: (v.strengths as string).trim(),
    weaknesses: (v.weaknesses as string).trim(),
    opportunities: (v.opportunities as string).trim(),
    threats: (v.threats as string).trim(),
  };
}

function normalizeTechRound(value: Record<string, unknown>): TechRound {
  const rawQuestions = Array.isArray(value.questions) ? value.questions : [];
  const questions = rawQuestions.flatMap((q): TechRound['questions'] => {
    if (!q || typeof q !== 'object') return [];
    const obj = q as Record<string, unknown>;
    if (typeof obj.id !== 'string' || typeof obj.text !== 'string' || typeof obj.rationale !== 'string' || typeof obj.branch !== 'string') return [];
    const options = (Array.isArray(obj.options) ? obj.options : [])
      .map(normalizeTechOption)
      .filter((o): o is TechOption => o !== null)
      .slice(0, 4);
    if (options.length < 2) return [];
    return [{
      id: obj.id,
      text: obj.text,
      rationale: obj.rationale,
      branch: obj.branch,
      options,
    }];
  }).slice(0, 3);
  return { done: value.done === true, questions };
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

export class OpenRouterLlm implements LlmClient {
  private readonly baseUrl: string;
  private readonly usageTracker: TokenUsageTracker;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: SessionLoggerLike;

  constructor(config: OpenRouterConfig) {
    this.apiKey = config.apiKey;
    this.model = config.model || DEFAULT_MODEL;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.usageTracker = config.usageTracker ?? new TokenUsageTracker();
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.logger = config.logger;
  }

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
          'The user may not know the answer upfront, so choices should explore plausible directions.',
          'Make questions dependency-aware and avoid MVP or out-of-scope decisions.',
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

  async nextSpecRound(input: {
    feature: FeatureSpec;
    selectedBehavior: FeatureBehaviorRef;
    productDescription: string;
    specAnswers: DiscoveryAnswer[];
    previousRounds: DiscoveryRound[];
  }): Promise<DiscoveryRound> {
    const roundNumber = input.previousRounds.length + 1;
    const body = await this.chatJson('nextSpecRound', [
      { role: 'system', content: SPEC_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Generate spec-discovery round ${roundNumber} focused on implementing ONLY this single behavior of feature "${input.feature.title}":`,
          `> ${input.selectedBehavior.text}`,
          '',
          'Stay strictly technical and tightly scoped to this one behavior: architecture, modules, data flow, interfaces, storage, dependencies, failure modes, tests required to make this behavior work.',
          'Do not ask about other behaviors of the same feature — they will be specced separately.',
          'Do not re-ask product/user questions — user-facing behavior is already settled.',
          'Each question must reduce real technical uncertainty for the engineer who will implement this behavior.',
          'Each question MUST include 2-5 plausible choices (mutually distinct) so the user can pick one — no open-ended questions.',
          '',
          'Round rules:',
          '- Round 1: you MUST return 3-5 substantive technical questions. Do NOT return done=true on round 1. Even simple behaviors have decisions worth confirming.',
          '- Round 2+: return new non-overlapping questions, or set done=true and questions=[] when enough is known.',
          '- Never repeat a branch that already has an answer; new questions may depend on prior answers.',
          '',
          `Feature context (the behavior above belongs to this feature, but the spec is for the behavior only):\n${JSON.stringify(input.feature, null, 2)}`,
          '',
          `Product description context:\n${input.productDescription || 'None provided.'}`,
          '',
          `Structured spec answers so far:\n${JSON.stringify(input.specAnswers, null, 2)}`,
          '',
          `Previous spec rounds:\n${JSON.stringify(input.previousRounds, null, 2)}`,
        ].join('\n'),
      },
    ], {
      name: 'spec_round',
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

    const normalized = normalizeDiscoveryRound(body);
    if (roundNumber === 1 && normalized.questions.length === 0) {
      const retry = await this.chatJson('nextSpecRound:retry', [
        { role: 'system', content: SPEC_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            'Your previous response had zero questions for round 1. That is not allowed.',
            'Return exactly 3-5 technical spec-discovery questions about this feature.',
            'Each question must have 2-5 mutually distinct choices and target a real implementation decision (architecture, data, interfaces, storage, failure modes, tests).',
            '',
            `Feature:\n${JSON.stringify(input.feature, null, 2)}`,
          ].join('\n'),
        },
      ], {
        name: 'spec_round',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['done', 'questions'],
          properties: {
            done: { type: 'boolean' },
            questions: {
              type: 'array',
              minItems: 3,
              maxItems: 5,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'text', 'rationale', 'choices', 'branch', 'dependsOn'],
                properties: {
                  id: { type: 'string' },
                  text: { type: 'string' },
                  rationale: { type: 'string' },
                  choices: { type: 'array', minItems: 2, maxItems: 5, items: { type: 'string' } },
                  branch: { type: 'string' },
                  dependsOn: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
      });
      return { done: false, questions: normalizeDiscoveryRound(retry).questions };
    }
    return normalized;
  }

  async finalizeSpec(input: SpecState, options?: { onChunk?: (chunk: string) => void }): Promise<string> {
    return this.chatStreamOrText('finalizeSpec', [
      { role: 'system', content: SPEC_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Write a clear technical design spec in markdown focused on implementing ONLY this single behavior of feature "${input.feature.title}":`,
          `> ${input.selectedBehavior.text}`,
          '',
          'Use the structured spec answers as resolved decisions. Scope every section to this one behavior; do not describe how other behaviors of the same feature work.',
          `Required sections (in order): "# ${input.feature.title}: behavior ${input.selectedBehavior.index} Spec", "## Behavior" (quote the behavior text verbatim), "## Goal", "## Architecture", "## Components", "## Data Flow", "## File Layout", "## Dependencies", "## Failure Modes", "## Testing", "## Open Implementation Questions".`,
          'Architecture section: 2-3 sentences naming the approach for this behavior. Components: each unit with one clear responsibility and its interface. File Layout: exact file paths to create or modify. Testing: which test levels and what each verifies for this behavior.',
          'Apply DRY and YAGNI. Do not include implementation step-by-step tasks — that belongs to a separate plan.',
          'Do not invent decisions the user did not make; surface them in "Open Implementation Questions" instead.',
          '',
          JSON.stringify(input, null, 2),
        ].join('\n'),
      },
    ], options?.onChunk);
  }

  async nextTechRound(input: {
    features: FeatureSpec[];
    productDescription: string;
    techAnswers: TechAnswer[];
    previousRounds: TechRound[];
  }): Promise<TechRound> {
    const roundNumber = input.previousRounds.length + 1;
    const body = await this.chatJson('nextTechRound', [
      { role: 'system', content: TECH_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Generate tech-discovery round ${roundNumber} for the SOURCE CODE REPOSITORY of the product described below.`,
          'Every question is about how the codebase is built: language, runtime, framework, storage tech, testing library, build tool, CI, deployment target, error-handling style, code-organization conventions, etc.',
          'Do NOT ask about product features, end-user workflows, business rules, or domain concepts — those are out of scope.',
          'Return 0-3 questions. Each question targets one specific engineering decision.',
          'Each question MUST include 2-4 options. For every option, include a one-sentence SWOT analysis (strengths, weaknesses, opportunities, threats) so the user can pick informed.',
          'Be concrete: name actual languages, libraries, services — not categories. Pick options that fit the product\'s implied scale.',
          'Do not re-ask branches that already have an answer. Branches must be unique per round.',
          '',
          'Round rules:',
          '- Round 1: you MUST return 2-3 substantive questions. Do NOT return done=true on round 1.',
          '- Round 2+: return new non-overlapping questions, or set done=true and questions=[] when enough is known.',
          '',
          `Product description:\n${input.productDescription || '(none provided)'}`,
          '',
          `Features (the stack must support all of them):\n${input.features.map((f, i) => `${i + 1}. ${f.title} — ${f.summary}`).join('\n') || '(none yet)'}`,
          '',
          `Tech answers so far:\n${JSON.stringify(input.techAnswers, null, 2)}`,
          '',
          `Previous rounds:\n${JSON.stringify(input.previousRounds, null, 2)}`,
        ].join('\n'),
      },
    ], {
      name: 'tech_round',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['done', 'questions'],
        properties: {
          done: { type: 'boolean' },
          questions: {
            type: 'array',
            maxItems: 3,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'text', 'rationale', 'branch', 'options'],
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                rationale: { type: 'string' },
                branch: { type: 'string' },
                options: {
                  type: 'array',
                  minItems: 2,
                  maxItems: 4,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name', 'strengths', 'weaknesses', 'opportunities', 'threats'],
                    properties: {
                      name: { type: 'string' },
                      strengths: { type: 'string' },
                      weaknesses: { type: 'string' },
                      opportunities: { type: 'string' },
                      threats: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    return normalizeTechRound(body);
  }

  async writeTechDocuments(input: {
    features: FeatureSpec[];
    productDescription: string;
    techAnswers: TechAnswer[];
  }): Promise<{ stack: string; principles: string }> {
    const body = await this.chatJson('writeTechDocuments', [
      { role: 'system', content: TECH_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          'Using the tech answers below, write two markdown documents:',
          '',
          '## "stack"',
          'Commits to the chosen language, runtime, frameworks, storage, testing, build, and deploy tools.',
          'Use "## " subsections. Each line states the chosen tool with one short rationale referring back to the user\'s pick.',
          '',
          '## "principles"',
          'Engineering principles for the SOURCE CODE REPOSITORY ONLY. How the developer writes, structures, tests, names, ships, and reviews this app\'s own code.',
          '',
          'Required topics (cover each in one short subsection):',
          '- Code organization: file/module structure, boundary rules, what belongs together vs apart.',
          '- Testing: which test layers, what each verifies, what level of coverage is expected.',
          '- Error handling: how errors are raised/propagated/logged in this codebase.',
          '- Naming & comments: identifier style, when to add comments, when not to.',
          '- Dependencies: when a third-party library is justified vs reinventing.',
          '- Commits & PRs: granularity, message style, review expectations.',
          '',
          'Hard rules — do NOT write principles about any of the following:',
          '- Product-domain concepts (story maps, slices, releases, KPIs, incidents, evidence timelines, etc.). Those are PRODUCT requirements, not codebase principles.',
          '- End-user workflows ("merges optimize for trunk-based dev", "release overrides require...").',
          '- What the product does for its users or what data the product persists.',
          '- Architecture of the PRODUCT (e.g., "Postgres is canonical, OpenSearch is derived"). Stack file is for tool choice; principles file is for *how the code is written*, not data architecture.',
          'If you find yourself describing a feature or a product rule, delete it. Reframe as a coding rule or omit.',
          '',
          'Good examples of principles (style and shape):',
          '- "Each module exports one primary type or function; if you need two unrelated things, split the file."',
          '- "Errors are wrapped at every layer boundary with %w plus the operation name; never log-and-ignore."',
          '- "No abstraction is introduced until the same shape appears three times."',
          '- "Tests use the real database via Testcontainers; no DB mocks."',
          '- "Comments explain WHY only; the WHAT must be obvious from the code."',
          '',
          'Both documents must be self-contained markdown starting with a single H1 ("# Stack" or "# Principles").',
          '',
          `Product description (CONTEXT ONLY — for guessing scale; do NOT copy concepts):\n${input.productDescription || '(none provided)'}`,
          '',
          `Features (CONTEXT ONLY — for guessing scale; do NOT copy concepts):\n${input.features.map((f, i) => `${i + 1}. ${f.title} — ${f.summary}`).join('\n') || '(none yet)'}`,
          '',
          `Tech answers (use directly):\n${JSON.stringify(input.techAnswers, null, 2)}`,
        ].join('\n'),
      },
    ], {
      name: 'tech_documents',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['stack', 'principles'],
        properties: {
          stack: { type: 'string' },
          principles: { type: 'string' },
        },
      },
    });

    return {
      stack: typeof body.stack === 'string' ? body.stack : '',
      principles: typeof body.principles === 'string' ? body.principles : '',
    };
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
      ? 'No comments were attached. Just polish the spec for clarity without changing the substance.'
      : input.comments
          .map((c, i) => `[Comment ${i + 1} at char offset ${c.position}]: ${c.text}`)
          .join('\n');
    return this.chatStreamOrText('rewriteSpec', [
      { role: 'system', content: SPEC_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          `Rewrite the spec below for feature "${input.feature.title}", behavior ${input.selectedBehavior.index}, addressing the reviewer comments.`,
          `Behavior: ${input.selectedBehavior.text}`,
          '',
          'Reviewer comments (treat each as an instruction or concern to address; preserve sections the user did not comment on):',
          commentBlock,
          '',
          'Return the COMPLETE revised spec markdown using the same section structure as the original. Do not include change notes or a changelog — only the revised spec.',
          '',
          'Previous spec:',
          input.previousSpec,
        ].join('\n'),
      },
    ], options?.onChunk);
  }

  async finalizeDescription(input: RequirementState): Promise<string> {
    return this.chatText('finalizeDescription', [
      { role: 'system', content: DISCOVERY_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          'Write a clear markdown product description from this discovery session.',
          'Preserve idea breadth. Do not define an MVP and do not ask for out-of-scope decisions.',
          'Include sections for initial idea, users, concrete usage examples, resolved decisions grouped by branch, and later planning notes.',
          '',
          JSON.stringify(input, null, 2),
        ].join('\n'),
      },
    ]);
  }

  async proposeFeatures(input: { description: string }): Promise<FeatureSpec[]> {
    const body = await this.chatJson('proposeFeatures', [
      { role: 'system', content: DISCOVERY_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          'Propose a feature list for the product described below.',
          'Frame every feature strictly from the user\'s perspective and observable behavior.',
          'A feature is something the user can do or experience, not an implementation chunk.',
          '',
          'Hard rule for every behavior: a tester must be able to confirm or deny it by watching a single session. If the statement cannot be verified by observing a concrete action, screen, file, or output, it does not belong.',
          '',
          'Forbidden categories:',
          '- Implementation/internal work: "create a data model", "implement", "build", "design", "store X in Y", "expose an API", "add a service", "set up infrastructure".',
          '- Perception, positioning, mental models, or marketing framing: "user sees the workspace as ...", "user feels ...", "user experiences ... rather than ...", "user perceives ...", "instead of ...", "rather than a collection of ...". These describe how the user thinks about the product, not what they do or get.',
          '- Vague capability claims with no concrete object: "user gets value", "user works efficiently", "system is reliable".',
          '',
          'Good examples (concrete, verifiable):',
          '- "User runs `asdf features` and sees a confirmation that N feature files were written."',
          '- "Admin opens the audit log and sees an entry for each release approval in the last 30 days."',
          '- "Reviewer rejects a merge request and the author receives the rejection comment in their merge request view."',
          '',
          'For each feature provide:',
          '- slug: kebab-case identifier.',
          '- title: short noun phrase naming the user-facing capability.',
          '- summary: one sentence starting with "A user can ..." describing a concrete capability (not a perception). Avoid "the user sees X as Y".',
          '- behaviors: 2-6 verifiable user-observable actions or outcomes. Start each with the actor (e.g., "User ...", "Admin ...", "Reviewer ..."). Each must describe a specific action taken or a specific artifact/screen/output produced.',
          '',
          'Return between 3 and 12 features. Cover the product\'s user-facing surface. Skip MVP scoping.',
          '',
          input.description,
        ].join('\n'),
      },
    ], {
      name: 'feature_list',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['features'],
        properties: {
          features: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['slug', 'title', 'summary', 'behaviors'],
              properties: {
                slug: { type: 'string' },
                title: { type: 'string' },
                summary: { type: 'string' },
                behaviors: {
                  type: 'array',
                  minItems: 1,
                  items: { type: 'string' },
                },
              },
            },
          },
        },
      },
    });

    return normalizeFeatures(body);
  }

  async reviewDescription(input: { description: string }): Promise<string[]> {
    const body = await this.chatJson('reviewDescription', [
      { role: 'system', content: DISCOVERY_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          'Review this product description for critical discovery gaps.',
          'Do not require MVP or out-of-scope decisions.',
          'Focus on missing users, concrete usage examples, before/during/after journey details, and unclear idea variations.',
          '',
          input.description,
        ].join('\n'),
      },
    ], {
      name: 'review_gaps',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['gaps'],
        properties: {
          gaps: {
            type: 'array',
            items: { type: 'string' },
          },
        },
      },
    });

    return stringArray(body.gaps);
  }

  private async chatJson(label: string, messages: ChatMessage[], jsonSchema: JsonSchema): Promise<Record<string, unknown>> {
    const content = await this.chat(label, messages, {
      type: 'json_schema',
      json_schema: {
        name: jsonSchema.name,
        strict: true,
        schema: jsonSchema.schema,
      },
    });

    return parseJsonObject(content);
  }

  private async chatText(label: string, messages: ChatMessage[]): Promise<string> {
    return this.chat(label, messages);
  }

  private async chatStreamOrText(
    label: string,
    messages: ChatMessage[],
    onChunk?: (chunk: string) => void,
  ): Promise<string> {
    if (!onChunk) return this.chat(label, messages);
    return this.chatStream(label, messages, onChunk);
  }

  private async chatStream(
    label: string,
    messages: ChatMessage[],
    onChunk: (chunk: string) => void,
  ): Promise<string> {
    const requestBody = {
      model: this.model,
      messages,
      stream: true,
    };

    await this.logger?.log('llm_request', {
      provider: 'openrouter',
      label,
      url: `${this.baseUrl}/chat/completions`,
      body: requestBody,
      streaming: true,
    });

    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const text = await response.text();
      await this.logger?.log('llm_response', {
        provider: 'openrouter', label, status: response.status, ok: false, body: text,
      });
      throw new Error(`OpenRouter request failed with HTTP ${response.status}: ${text}`);
    }
    if (!response.body) {
      throw new Error('OpenRouter response has no body for streaming.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let usage: OpenRouterResponse['usage'];
    let streamError: string | undefined;
    let lastPayloadSeen = '';

    const extractDeltaText = (delta: unknown): string => {
      if (typeof delta === 'string') return delta;
      if (Array.isArray(delta)) {
        return delta
          .map((part) => {
            if (typeof part === 'string') return part;
            if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
              return (part as { text: string }).text;
            }
            return '';
          })
          .join('');
      }
      return '';
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIndex: number;
        while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
          const rawLine = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);
          const line = rawLine.trim();
          if (line === '' || line.startsWith(':')) continue; // skip comments / SSE pings
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            buffer = '';
            break;
          }
          lastPayloadSeen = payload;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(payload) as Record<string, unknown>;
          } catch {
            continue;
          }
          // OpenRouter (and some upstreams) signal errors mid-stream with an `error` field
          // alongside a 200 status. Surface it instead of silently swallowing.
          const errorField = parsed.error as { message?: unknown; code?: unknown; metadata?: unknown } | undefined;
          if (errorField && (typeof errorField.message === 'string' || typeof errorField.code !== 'undefined')) {
            const msg = typeof errorField.message === 'string' ? errorField.message : JSON.stringify(errorField);
            streamError = msg;
          }
          const choices = parsed.choices as Array<{ delta?: { content?: unknown }; finish_reason?: string }> | undefined;
          const delta = choices?.[0]?.delta?.content;
          const extracted = extractDeltaText(delta);
          if (extracted.length > 0) {
            fullText += extracted;
            onChunk(extracted);
          }
          const u = parsed.usage as OpenRouterResponse['usage'];
          if (u) usage = u;
        }
      }
    } finally {
      reader.releaseLock?.();
    }

    await this.logger?.log('llm_response', {
      provider: 'openrouter', label, status: response.status, ok: true, usage, streamed: true,
      streamError, lastPayloadSeen: lastPayloadSeen.slice(0, 500),
    });
    if (usage) {
      this.usageTracker.record(label, usage);
      await this.logger?.log('llm_usage', {
        provider: 'openrouter', label, usage, session: this.usageTracker.snapshot(),
      });
    }

    if (streamError) {
      throw new Error(`OpenRouter error (model "${this.model}"): ${streamError}`);
    }
    if (fullText.length === 0) {
      const hint = lastPayloadSeen
        ? ` Last payload seen: ${lastPayloadSeen.slice(0, 200)}`
        : ' No SSE payloads were received.';
      throw new Error(`OpenRouter stream returned no content for model "${this.model}".${hint}`);
    }
    return fullText;
  }

  private async chat(label: string, messages: ChatMessage[], responseFormat?: object): Promise<string> {
    const requestBody = {
      model: this.model,
      messages,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    };

    await this.logger?.log('llm_request', {
      provider: 'openrouter',
      label,
      url: `${this.baseUrl}/chat/completions`,
      body: requestBody,
    });

    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    });

    const body = await response.json() as OpenRouterResponse;
    await this.logger?.log('llm_response', {
      provider: 'openrouter',
      label,
      status: response.status,
      ok: response.ok,
      usage: body.usage,
      body,
    });

    if (!response.ok) {
      throw new Error(body.error?.message ?? `OpenRouter request failed with HTTP ${response.status}`);
    }

    // OpenRouter sometimes returns HTTP 200 with an `error` object instead of `choices`
    // (rate limits, upstream provider errors, content filtering, etc.). Surface the message.
    if (body.error?.message) {
      throw new Error(`OpenRouter error (model "${this.model}"): ${body.error.message}`);
    }

    this.usageTracker.record(label, body.usage);
    await this.logger?.log('llm_usage', {
      provider: 'openrouter',
      label,
      usage: body.usage,
      session: this.usageTracker.snapshot(),
    });
    const content = contentToString(body.choices?.[0]?.message?.content);
    if (!content) {
      const rawFinish = body.choices?.[0] && 'finish_reason' in body.choices[0]
        ? (body.choices[0] as { finish_reason?: unknown }).finish_reason
        : undefined;
      const finishReason = typeof rawFinish === 'string'
        ? rawFinish
        : rawFinish === undefined
          ? 'no choices returned'
          : JSON.stringify(rawFinish);
      throw new Error(`OpenRouter response had no message content (model "${this.model}", finish_reason: ${finishReason}).`);
    }
    return content;
  }
}

export function openRouterConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OpenRouterConfig {
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is required when ASDF_LLM=openrouter.');
  }
  if (!apiKey.startsWith('sk-or-')) {
    throw new Error('OPENROUTER_API_KEY appears malformed. Expected an OpenRouter key starting with sk-or-.');
  }

  return {
    apiKey,
    model: env.OPENROUTER_MODEL ?? DEFAULT_MODEL,
    baseUrl: env.OPENROUTER_BASE_URL,
  };
}
