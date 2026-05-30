import type {
  DiscoveryAnswer,
  DiscoveryQuestion,
  DiscoveryRound,
  FeatureSpec,
  LlmClient,
  RequirementAnswer,
  RequirementState,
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

    this.usageTracker.record(label, body.usage);
    await this.logger?.log('llm_usage', {
      provider: 'openrouter',
      label,
      usage: body.usage,
      session: this.usageTracker.snapshot(),
    });
    const content = contentToString(body.choices?.[0]?.message?.content);
    if (!content) throw new Error('OpenRouter response did not include message content.');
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
