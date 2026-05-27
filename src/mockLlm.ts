import type { LlmClient, RequirementAnswer, RequirementState } from './types.js';

function hasWeakAnswer(a: RequirementAnswer): boolean {
  const v = a.answer.toLowerCase();
  return v.length < 8 || ['idk', 'unknown', 'not sure', 'tbd', 'n/a'].some((x) => v.includes(x));
}

export class SmallContextMockLlm implements LlmClient {
  async nextQuestions(input: {
    ideaSummary: string;
    interviewAnswers: RequirementAnswer[];
    previousRounds: RequirementState['refinementRounds'];
  }): Promise<string[]> {
    const weak = input.interviewAnswers.filter(hasWeakAnswer).map((a) => a.question);

    const needed: string[] = [];
    const allText = `${input.ideaSummary}\n${input.interviewAnswers.map((a) => `${a.question}: ${a.answer}`).join('\n')}`.toLowerCase();

    if (!allText.includes('user')) needed.push('Who are the primary users and what is their technical level?');
    if (!(allText.includes('success criteria') || allText.includes('success metric') || allText.includes('define success'))) needed.push('How will you define success for this product in the first 30 days?');
    if (!allText.includes('out of scope')) needed.push('What is explicitly out of scope for this prototype?');
    if (!allText.includes('storage') && !allText.includes('file')) needed.push('What data must be persisted, and where should it be stored?');

    weak.forEach((q) => needed.push(`Please clarify this area with concrete details: ${q}`));

    const alreadyAsked = new Set(input.previousRounds.flatMap((r) => r.questions.map((q) => q.question)));
    const deduped = needed.filter((q) => !alreadyAsked.has(q));

    return deduped.slice(0, 6);
  }

  async finalizeDescription(input: RequirementState): Promise<string> {
    const rounds = input.refinementRounds
      .map((r) => `Round ${r.round}:\n${r.questions.map((q) => `- ${q.question}\n  ${q.answer}`).join('\n')}`)
      .join('\n\n');

    return [
      '# Product Description',
      '',
      '## Initial Idea',
      input.ideaSummary,
      '',
      '## Interview',
      ...input.interviewAnswers.map((a) => `- **${a.question}** ${a.answer}`),
      '',
      '## Refinement Rounds',
      rounds || 'No extra rounds were needed.',
      '',
      '## Outcome',
      'The requirements are considered coherent enough for prototype implementation.',
    ].join('\n');
  }

  async reviewDescription(input: { description: string }): Promise<string[]> {
    const text = input.description.toLowerCase();
    const gaps: string[] = [];

    if (!text.includes('out of scope')) gaps.push('Missing out-of-scope section may cause scope creep.');
    if (!text.includes('success')) gaps.push('No success criteria detected. Add measurable target(s).');
    if (!text.includes('user')) gaps.push('Primary user definition appears missing or too vague.');

    return gaps;
  }
}
