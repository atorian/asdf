import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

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

export function createPrompt() {
  const scripted = readScriptedAnswers();
  if (scripted) {
    return {
      async ask(question: string): Promise<string> {
        const value = scripted.answers[scripted.index++];
        if (typeof value !== 'string') {
          throw new Error(`Not enough scripted answers provided. Missing answer for: ${question}`);
        }
        return value.trim();
      },
      close(): void {
        // no-op for scripted mode
      },
    };
  }

  const rl = createInterface({ input, output });

  return {
    async ask(question: string): Promise<string> {
      const value = await rl.question(`${question}\n> `);
      return value.trim();
    },
    close(): void {
      rl.close();
    },
  };
}
