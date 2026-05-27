export type RequirementAnswer = {
  question: string;
  answer: string;
};

export type DiscoveryQuestion = {
  id: string;
  text: string;
  rationale: string;
  choices: string[];
  branch: string;
  dependsOn: string[];
};

export type DiscoveryAnswer = {
  questionId: string;
  question: string;
  rationale: string;
  branch: string;
  choices: string[];
  selectedChoice?: string;
  freeText?: string;
};

export type DiscoveryRound = {
  done: boolean;
  questions: DiscoveryQuestion[];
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
