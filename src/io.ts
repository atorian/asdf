import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createTheme, type Theme } from './theme.js';
import type { SessionLoggerLike } from './sessionLogger.js';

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

export function createPrompt(options: PromptOptions = {}) {
  const scripted = readScriptedAnswers();
  const theme = options.theme ?? createTheme();

  async function recordChoiceAnswer(prompt: ChoicePrompt, raw: string): Promise<ChoiceAnswer> {
    const rawAnswer = raw.trim();
    const selectedIndex = /^\d+$/.test(rawAnswer) ? Number.parseInt(rawAnswer, 10) : NaN;
    const selectedChoice =
      Number.isInteger(selectedIndex) && selectedIndex >= 1 && selectedIndex <= prompt.choices.length
        ? prompt.choices[selectedIndex - 1]
        : undefined;
    const answer = selectedChoice
      ? { selectedChoice, freeText: undefined }
      : { selectedChoice: undefined, freeText: rawAnswer };

    await options.logger?.log('user_choice_answer', {
      question: prompt.question,
      rationale: prompt.rationale,
      choices: prompt.choices,
      rawAnswer,
      ...answer,
    });

    return answer;
  }

  function formatChoicePrompt(prompt: ChoicePrompt): string {
    const choices = prompt.choices.map((choice, index) => `${index + 1}. ${choice}`).join('\n');
    return `${prompt.question}\n${theme.dim(prompt.rationale)}\n${choices}\nOther: type your own answer`;
  }

  if (scripted) {
    return {
      async ask(question: string): Promise<string> {
        const value = scripted.answers[scripted.index++];
        if (typeof value !== 'string') {
          throw new Error(`Not enough scripted answers provided. Missing answer for: ${question}`);
        }
        const answer = value.trim();
        await options.logger?.log('user_answer', { question, answer });
        return answer;
      },
      async choose(prompt: ChoicePrompt): Promise<ChoiceAnswer> {
        const value = scripted.answers[scripted.index++];
        if (typeof value !== 'string') {
          throw new Error(`Not enough scripted answers provided. Missing answer for: ${prompt.question}`);
        }
        return recordChoiceAnswer(prompt, value);
      },
      close(): void {
        // no-op for scripted mode
      },
    };
  }

  const rl = createInterface({ input, output });

  return {
    async ask(question: string): Promise<string> {
      const value = await rl.question(`${question}\n${theme.promptMarker()}`);
      const answer = value.trim();
      await options.logger?.log('user_answer', { question, answer });
      return answer;
    },
    async choose(prompt: ChoicePrompt): Promise<ChoiceAnswer> {
      const value = await rl.question(`${formatChoicePrompt(prompt)}\n${theme.promptMarker()}`);
      return recordChoiceAnswer(prompt, value);
    },
    close(): void {
      rl.close();
    },
  };
}
