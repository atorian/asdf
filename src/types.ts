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
  discoveryAnswers: DiscoveryAnswer[];
  discoveryRounds: DiscoveryRound[];
};

export type FeatureSpec = {
  slug: string;
  title: string;
  summary: string;
  behaviors: string[];
};

export type LlmClient = {
  nextDiscoveryRound(input: {
    ideaSummary: string;
    interviewAnswers: RequirementAnswer[];
    discoveryAnswers: DiscoveryAnswer[];
    previousRounds: DiscoveryRound[];
  }): Promise<DiscoveryRound>;
  finalizeDescription(input: RequirementState): Promise<string>;
  reviewDescription(input: { description: string }): Promise<string[]>;
  proposeFeatures(input: { description: string }): Promise<FeatureSpec[]>;
};
