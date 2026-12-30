/** Token ceilings for a main interview answer with the default 8,192-token output reserve. */
export const answerBudget = {
  candidate: 18_355,
  documents: 12_237,
  history: 12_237,
  previous: 12_237,
  conversation: 24_473,
  profile: 12_237,
  instructions: 7_342,
  flexible: 23_250,
} as const;
