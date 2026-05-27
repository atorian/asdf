import { writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { LlmClient, RequirementAnswer, RequirementState } from './types.js';
import { createPrompt } from './io.js';

const INTERVIEW_QUESTIONS = [
  'What is the app idea in one paragraph?',
  'Who is this for?',
  'What is the main pain point?',
  'What is the smallest useful version (MVP)?',
  'Any constraints (time, tech, legal, budget)?',
];

export async function runIdeationFlow(llm: LlmClient, outputPath = 'product-description.md'): Promise<void> {
  const ui = createPrompt();
  try {
    console.log('--- Ideation flow started ---');
    const interviewAnswers: RequirementAnswer[] = [];

    for (const question of INTERVIEW_QUESTIONS) {
      const answer = await ui.ask(question);
      interviewAnswers.push({ question, answer });
    }

    const ideaSummary = interviewAnswers[0]?.answer ?? '';

    const state: RequirementState = {
      ideaSummary,
      interviewAnswers,
      refinementRounds: [],
    };

    let round = 1;
    while (round <= 3) {
      const nextQuestions = await llm.nextQuestions({
        ideaSummary,
        interviewAnswers: [...state.interviewAnswers, ...state.refinementRounds.flatMap((r) => r.questions)],
        previousRounds: state.refinementRounds,
      });

      if (nextQuestions.length === 0) break;

      console.log(`\nRound ${round}: follow-up questions`);
      const answered: RequirementAnswer[] = [];
      for (const q of nextQuestions) {
        const a = await ui.ask(q);
        answered.push({ question: q, answer: a });
      }
      state.refinementRounds.push({ round, questions: answered });
      round += 1;
    }

    const description = await llm.finalizeDescription(state);
    const out = resolve(outputPath);
    await writeFile(out, description, 'utf8');
    console.log(`\nSaved product description to ${out}`);
  } finally {
    ui.close();
  }
}

export async function runRefineFlow(llm: LlmClient, path = 'product-description.md'): Promise<void> {
  const abs = resolve(path);
  const description = await readFile(abs, 'utf8');
  const gaps = await llm.reviewDescription({ description });

  if (gaps.length === 0) {
    console.log('No critical holes/conflicts found.');
    return;
  }

  console.log('Potential critical holes/conflicts detected:');
  for (const gap of gaps) {
    console.log(`- ${gap}`);
  }
}
