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

export type FeatureBehaviorRef = {
  index: number;
  text: string;
};

export type SpecState = {
  feature: FeatureSpec;
  selectedBehavior: FeatureBehaviorRef;
  productDescription: string;
  specAnswers: DiscoveryAnswer[];
  specRounds: DiscoveryRound[];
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
  nextSpecRound(input: {
    feature: FeatureSpec;
    selectedBehavior: FeatureBehaviorRef;
    productDescription: string;
    specAnswers: DiscoveryAnswer[];
    previousRounds: DiscoveryRound[];
  }): Promise<DiscoveryRound>;
  finalizeSpec(input: SpecState, options?: { onChunk?: (chunk: string) => void }): Promise<string>;
  rewriteSpec(input: {
    feature: FeatureSpec;
    selectedBehavior: FeatureBehaviorRef;
    previousSpec: string;
    comments: SpecReviewComment[];
  }, options?: { onChunk?: (chunk: string) => void }): Promise<string>;
  nextTechRound(input: {
    features: FeatureSpec[];
    productDescription: string;
    techAnswers: TechAnswer[];
    previousRounds: TechRound[];
  }): Promise<TechRound>;
  writeTechDocuments(input: {
    features: FeatureSpec[];
    productDescription: string;
    techAnswers: TechAnswer[];
  }): Promise<{ stack: string; principles: string }>;
};

export type TechOption = {
  name: string;
  strengths: string;
  weaknesses: string;
  opportunities: string;
  threats: string;
};

export type TechQuestion = {
  id: string;
  text: string;
  rationale: string;
  branch: string;
  options: TechOption[];
};

export type TechRound = {
  done: boolean;
  questions: TechQuestion[];
};

export type TechAnswer = {
  questionId: string;
  question: string;
  branch: string;
  selectedOption?: TechOption;
  freeText?: string;
};

export type SpecReviewComment = {
  text: string;
  /** Character offset into the spec text where the user was when typing the comment. */
  position: number;
};
