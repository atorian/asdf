import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createTheme, type Theme } from './theme.js';
import type { SessionLoggerLike } from './sessionLogger.js';
import type { InkPromptStatus, SpecReviewResult, SpecStream, SpecStreamSubscriber } from './inkPrompt.js';
import type { ProgressState } from './tuiState.js';
import type { SpecReviewComment } from './types.js';

export type ReviewSpecRequest = {
  title: string;
  generate(onChunk: (chunk: string) => void): Promise<string>;
  rewrite(input: { previousSpec: string; comments: SpecReviewComment[] }, onChunk: (chunk: string) => void): Promise<string>;
  onProgress?(message: string): void;
};

export type ReviewSpecOutcome =
  | { kind: 'approve'; spec: string }
  | { kind: 'cancel'; spec: string };

function makeSpecStream(): { stream: SpecStream; emit: (chunk: string) => void; done: () => void; reset: () => void } {
  let subscriber: SpecStreamSubscriber | null = null;
  const stream: SpecStream = {
    subscribe(s) {
      subscriber = s;
      return () => {
        if (subscriber === s) subscriber = null;
      };
    },
  };
  return {
    stream,
    emit: (chunk) => subscriber?.onChunk(chunk),
    done: () => subscriber?.onDone(),
    reset: () => {
      subscriber = null;
    },
  };
}

type ScriptedAnswers = {
  answers: string[];
  index: number;
};

function readScriptedAnswers(): ScriptedAnswers | null {
  const raw = process.env.ASDF_SCRIPTED_ANSWERS;
  if (!raw) return null;

  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === 'string')) {
    throw new Error('ASDF_SCRIPTED_ANSWERS must be a JSON array of strings.');
  }

  return { answers: parsed, index: 0 };
}

type PromptOptions = {
  theme?: Theme;
  logger?: SessionLoggerLike;
  tuiStatus?: InkPromptStatus;
};

type ChoicePrompt = {
  question: string;
  rationale: string;
  choices: string[];
};

type ChoiceAnswer = {
  selectedChoice?: string;
  freeText?: string;
};

type PickResult = {
  index: number;
  choice: string;
} | null;

function resolveScriptedPick(prompt: ChoicePrompt, raw: string): PickResult {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    if (n >= 1 && n <= prompt.choices.length) {
      return { index: n - 1, choice: prompt.choices[n - 1] };
    }
  }
  const idx = prompt.choices.indexOf(trimmed);
  if (idx >= 0) return { index: idx, choice: prompt.choices[idx] };
  return null;
}

type PromptDisplayOptions = {
  title?: string;
  progress?: ProgressState;
};

function shouldUseInk(options: PromptOptions): options is PromptOptions & { tuiStatus: InkPromptStatus } {
  return process.env.ASDF_TUI !== '0' && Boolean(options.tuiStatus) && Boolean(input.isTTY) && Boolean(output.isTTY);
}

async function recordChoiceAnswer(
  prompt: ChoicePrompt,
  raw: string,
  logger?: SessionLoggerLike,
): Promise<ChoiceAnswer> {
  const rawAnswer = raw.trim();
  const selectedIndex = /^\d+$/.test(rawAnswer) ? Number.parseInt(rawAnswer, 10) : NaN;
  const selectedChoice =
    Number.isInteger(selectedIndex) && selectedIndex >= 1 && selectedIndex <= prompt.choices.length
      ? prompt.choices[selectedIndex - 1]
      : undefined;
  const answer = selectedChoice
    ? { selectedChoice, freeText: undefined }
    : { selectedChoice: undefined, freeText: rawAnswer };

  await logger?.log('user_choice_answer', {
    question: prompt.question,
    rationale: prompt.rationale,
    choices: prompt.choices,
    rawAnswer,
    ...answer,
  });

  return answer;
}

function formatChoicePrompt(prompt: ChoicePrompt, theme: Theme): string {
  const choices = prompt.choices.map((choice, index) => `${index + 1}. ${choice}`).join('\n');
  return `${prompt.question}\n${theme.dim(prompt.rationale)}\n${choices}\nOther: type your own answer`;
}

function createReadlinePrompt(theme: Theme, logger?: SessionLoggerLike) {
  const rl = createInterface({ input, output });

  return {
    isTui: false,
    async ask(question: string, _display: PromptDisplayOptions = {}): Promise<string> {
      const value = await rl.question(`${question}\n${theme.promptMarker()}`);
      const answer = value.trim();
      await logger?.log('user_answer', { question, answer });
      return answer;
    },
    async choose(prompt: ChoicePrompt, _display: PromptDisplayOptions = {}): Promise<ChoiceAnswer> {
      const value = await rl.question(`${formatChoicePrompt(prompt, theme)}\n${theme.promptMarker()}`);
      return recordChoiceAnswer(prompt, value, logger);
    },
    async pick(prompt: ChoicePrompt, _display: PromptDisplayOptions = {}): Promise<PickResult> {
      for (;;) {
        const raw = await rl.question(`${formatChoicePrompt(prompt, theme)}\n${theme.promptMarker()}`);
        const result = resolveScriptedPick(prompt, raw);
        if (result) {
          await logger?.log('user_pick', { question: prompt.question, ...result });
          return result;
        }
        console.log(`Please enter a number between 1 and ${prompt.choices.length}.`);
      }
    },
    async reviewSpec(request: ReviewSpecRequest): Promise<ReviewSpecOutcome> {
      const onChunk = (chunk: string) => { output.write(chunk); };
      const spec = await request.generate(onChunk);
      await logger?.log('spec_review_autoapprove', { reason: 'non-ink', length: spec.length });
      return { kind: 'approve', spec };
    },
    close(): void {
      rl.close();
    },
  };
}

export function createPrompt(options: PromptOptions = {}) {
  const scripted = readScriptedAnswers();
  const theme = options.theme ?? createTheme();

  if (scripted) {
    return {
      isTui: false,
      async ask(question: string, _display: PromptDisplayOptions = {}): Promise<string> {
        const value = scripted.answers[scripted.index++];
        if (typeof value !== 'string') {
          throw new Error(`Not enough scripted answers provided. Missing answer for: ${question}`);
        }
        const answer = value.trim();
        await options.logger?.log('user_answer', { question, answer });
        return answer;
      },
      async choose(prompt: ChoicePrompt, _display: PromptDisplayOptions = {}): Promise<ChoiceAnswer> {
        const value = scripted.answers[scripted.index++];
        if (typeof value !== 'string') {
          throw new Error(`Not enough scripted answers provided. Missing answer for: ${prompt.question}`);
        }
        return recordChoiceAnswer(prompt, value, options.logger);
      },
      async pick(prompt: ChoicePrompt, _display: PromptDisplayOptions = {}): Promise<PickResult> {
        const value = scripted.answers[scripted.index++];
        if (typeof value !== 'string') {
          throw new Error(`Not enough scripted answers provided. Missing pick for: ${prompt.question}`);
        }
        const result = resolveScriptedPick(prompt, value);
        if (!result) {
          throw new Error(`Scripted pick "${value}" does not match any choice for: ${prompt.question}`);
        }
        await options.logger?.log('user_pick', { question: prompt.question, ...result });
        return result;
      },
      async reviewSpec(request: ReviewSpecRequest): Promise<ReviewSpecOutcome> {
        // Scripted mode auto-approves the first generation. Tests verify file contents, not UI flow.
        const spec = await request.generate(() => {});
        await options.logger?.log('spec_review_autoapprove', { reason: 'scripted', length: spec.length });
        return { kind: 'approve', spec };
      },
      close(): void {
        // no-op for scripted mode
      },
    };
  }

  if (shouldUseInk(options)) {
    let fallback: ReturnType<typeof createReadlinePrompt> | null = null;
    const getFallback = () => {
      fallback ??= createReadlinePrompt(theme, options.logger);
      return fallback;
    };
    const tui = import('./inkPrompt.js')
      .then((module) => module.createInkPromptRenderer({ status: options.tuiStatus }))
      .catch(async (error: unknown) => {
        await options.logger?.log('tui_fallback', {
          reason: error instanceof Error ? error.message : String(error),
        });
        console.warn(theme.warning('Ink could not start in this runtime. Falling back to plain prompts.'));
        return null;
      });

    return {
      isTui: true,
      async ask(question: string, display: PromptDisplayOptions = {}): Promise<string> {
        const renderer = await tui;
        if (!renderer) return getFallback().ask(question, display);

        const answer = await renderer.ask({
          title: display.title ?? 'ideation',
          question,
          progress: display.progress,
        });
        await options.logger?.log('user_answer', { question, answer });
        return answer;
      },
      async choose(prompt: ChoicePrompt, display: PromptDisplayOptions = {}): Promise<ChoiceAnswer> {
        const renderer = await tui;
        if (!renderer) return getFallback().choose(prompt, display);

        const value = await renderer.ask({
          title: display.title ?? 'discovery',
          question: prompt.question,
          rationale: prompt.rationale,
          choices: prompt.choices,
          progress: display.progress,
        });
        return recordChoiceAnswer(prompt, value, options.logger);
      },
      async pick(prompt: ChoicePrompt, display: PromptDisplayOptions = {}): Promise<PickResult> {
        const renderer = await tui;
        if (!renderer) return getFallback().pick(prompt, display);

        const result = await renderer.pick({
          title: display.title ?? 'pick',
          question: prompt.question,
          rationale: prompt.rationale,
          choices: prompt.choices,
          progress: display.progress,
        });
        await options.logger?.log('user_pick', { question: prompt.question, result });
        return result;
      },
      async reviewSpec(request: ReviewSpecRequest): Promise<ReviewSpecOutcome> {
        const renderer = await tui;
        if (!renderer) return getFallback().reviewSpec(request);

        let currentSpec = '';
        let pendingComments: SpecReviewComment[] = [];
        for (;;) {
          const harness = makeSpecStream();
          const reviewPromise = renderer.reviewSpec({
            title: request.title,
            initialSpec: '',
            stream: harness.stream,
          });
          const generatePromise = (pendingComments.length === 0 && currentSpec === ''
            ? request.generate((chunk) => harness.emit(chunk))
            : request.rewrite({ previousSpec: currentSpec, comments: pendingComments }, (chunk) => harness.emit(chunk))
          ).then((spec) => { harness.done(); return spec; });

          const [generated, outcome] = await Promise.all([generatePromise, reviewPromise]);
          currentSpec = generated;
          await options.logger?.log('spec_review_result', {
            kind: outcome.kind,
            comments: outcome.kind === 'request-changes' ? outcome.comments.length : 0,
          });

          if (outcome.kind === 'approve') return { kind: 'approve', spec: outcome.spec };
          if (outcome.kind === 'cancel') return { kind: 'cancel', spec: outcome.spec };

          pendingComments = outcome.comments;
          request.onProgress?.(`Rewriting spec with ${outcome.comments.length} comment(s)...`);
        }
      },
      close(): void {
        void tui.then((renderer) => renderer?.close());
        fallback?.close();
      },
    };
  }

  return createReadlinePrompt(theme, options.logger);
}
