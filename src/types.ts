export type RequirementAnswer = {
  question: string;
  answer: string;
};

export type RequirementState = {
  ideaSummary: string;
  interviewAnswers: RequirementAnswer[];
  refinementRounds: Array<{
    round: number;
    questions: RequirementAnswer[];
  }>;
};

export type LlmClient = {
  nextQuestions(input: {
    ideaSummary: string;
    interviewAnswers: RequirementAnswer[];
    previousRounds: RequirementState['refinementRounds'];
  }): Promise<string[]>;
  finalizeDescription(input: RequirementState): Promise<string>;
  reviewDescription(input: { description: string }): Promise<string[]>;
};
