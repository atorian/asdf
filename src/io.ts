import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createTheme, type Theme } from './theme.js';
import type { SessionLoggerLike } from './sessionLogger.js';
import type { InkPromptStatus } from './inkPrompt.js';
import type { ProgressState } from './tuiState.js';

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
      close(): void {
        void tui.then((renderer) => renderer?.close());
        fallback?.close();
      },
    };
  }

  return createReadlinePrompt(theme, options.logger);
}
