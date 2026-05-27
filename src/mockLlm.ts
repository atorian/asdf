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
}
