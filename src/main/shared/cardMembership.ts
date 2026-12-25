export type CardMembershipChange = { cardIds: string[]; selected: boolean } & (
  | { kind: 'tag' | 'collection'; id: string }
  | { kind: 'moodboard' }
);
