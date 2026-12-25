import type { CardMembershipChange } from '@arc-main-shared/cardMembership';
import { invalidateTagsCache, resolveBackend } from '../../services/db/backend';
import { notifyCardsChanged, notifyMoodboardBoardChanged, notifyTagsChanged } from '../../services/db/events';
import type { CardRecord } from '../../services/db';
import {
  addCardToMoodboard,
  getAllCollections,
  getCardById,
  permanentDeleteCard,
  removeCardFromMoodboard,
  restoreCard,
  softDeleteCards,
  updateCardPayload
} from '../../services/db';
import { addCollectionToCardIds, removeCollectionFromCardIds } from '@arc-main-shared/collectionHierarchy';
import { showAppNotification } from '../../services/notificationService';

export function libraryMapsFromCards(
  cardsById: ReadonlyMap<string, CardRecord>,
  ids: readonly string[]
): {
  libraryIdByCard: Map<string, string | undefined>;
  sourceRootByCard: Map<string, string | undefined>;
} {
  const libraryIdByCard = new Map<string, string | undefined>();
  const sourceRootByCard = new Map<string, string | undefined>();
  for (const id of ids) {
    const card = cardsById.get(id);
    libraryIdByCard.set(id, card?.libraryId);
    sourceRootByCard.set(id, card?.libraryRoot);
  }
  return { libraryIdByCard, sourceRootByCard };
}

export async function bulkSendToTrash(
  cardIds: readonly string[],
  libraryIdByCard?: ReadonlyMap<string, string | undefined>
): Promise<string[]> {
  const affected = [...new Set(cardIds)];
  await softDeleteCards(affected.map((cardId) => ({ cardId, libraryId: libraryIdByCard?.get(cardId) })));
  return affected;
}

export async function bulkPermanentDelete(
  cardIds: readonly string[],
  libraryIdByCard?: ReadonlyMap<string, string | undefined>
): Promise<string[]> {
  if (cardIds.length === 0) return [];
  const { requestDestructiveConfirm } = await import('../../services/destructiveConfirm');
  const token = await requestDestructiveConfirm({
    kind: 'permanent-delete-card',
    uses: cardIds.length
  });
  const affected: string[] = [];
  for (const cardId of cardIds) {
    await permanentDeleteCard(cardId, token, libraryIdByCard?.get(cardId));
    affected.push(cardId);
  }
  return affected;
}

export async function bulkRestore(
  cardIds: readonly string[],
  options?: {
    libraryIdByCard?: ReadonlyMap<string, string | undefined>;
    sourceRootByCard?: ReadonlyMap<string, string | undefined>;
  }
): Promise<string[]> {
  const affected: string[] = [];
  let originMissing = 0;
  let filesUnavailable = 0;
  let otherFail = 0;
  for (const cardId of cardIds) {
    const result = await restoreCard(cardId, {
      libraryId: options?.libraryIdByCard?.get(cardId),
      sourceLibraryRoot: options?.sourceRootByCard?.get(cardId)
    });
    if (result.ok) {
      affected.push(cardId);
      continue;
    }
    if (result.error === 'origin-missing') originMissing += 1;
    else if (result.error === 'files-unavailable') filesUnavailable += 1;
    else otherFail += 1;
  }
  if (originMissing + filesUnavailable + otherFail > 0) {
    showAppNotification({
      message:
        originMissing > 0
          ? 'Часть карточек не восстановлена: библиотека недоступна. Откройте карточку, чтобы выбрать, куда восстановить.'
          : filesUnavailable > 0
            ? 'Часть карточек не восстановлена: файлы недоступны.'
            : 'Не удалось восстановить часть карточек.',
      variant: 'danger'
    });
  }
  return affected;
}

/** Null means local storage or a renderer with an older preload. */
async function applySelection(change: CardMembershipChange): Promise<string[] | null> {
  if (!change.cardIds.length) return [];
  if (typeof window === 'undefined' || !window.arc?.storageChangeCardMembership || await resolveBackend() !== 'file') {
    return null;
  }
  let affected: string[] | undefined;
  try {
    affected = await window.arc.storageChangeCardMembership(change);
    return affected;
  } finally {
    // A disk error can interrupt the batch after some cards have been saved.
    if (!affected || affected.length) {
      if (change.kind === 'tag') invalidateTagsCache();
      notifyCardsChanged({
        cardIds: affected ?? change.cardIds,
        collectionsChanged: change.kind === 'collection'
      });
      if (change.kind === 'tag') notifyTagsChanged();
      if (change.kind === 'moodboard' && !change.selected) notifyMoodboardBoardChanged();
    }
  }
}

export async function bulkAddMissingToMoodboard(
  cardIds: readonly string[],
  moodboardCardIds: ReadonlySet<string>
): Promise<string[]> {
  const saved = await applySelection({ kind: 'moodboard', selected: true, cardIds: [...cardIds] });
  if (saved) return saved;
  const affected: string[] = [];
  for (const cardId of cardIds) {
    if (moodboardCardIds.has(cardId)) continue;
    await addCardToMoodboard(cardId);
    affected.push(cardId);
  }
  return affected;
}

export async function bulkRemoveFromMoodboard(
  cardIds: readonly string[],
  moodboardCardIds: ReadonlySet<string>
): Promise<string[]> {
  const saved = await applySelection({ kind: 'moodboard', selected: false, cardIds: [...cardIds] });
  if (saved) return saved;
  const affected: string[] = [];
  for (const cardId of cardIds) {
    if (!moodboardCardIds.has(cardId)) continue;
    await removeCardFromMoodboard(cardId);
    affected.push(cardId);
  }
  return affected;
}

export async function bulkAddToCollection(
  cardIds: readonly string[],
  collectionId: string
): Promise<string[]> {
  const saved = await applySelection({ kind: 'collection', id: collectionId, selected: true, cardIds: [...cardIds] });
  if (saved) return saved;
  const collections = await getAllCollections();
  const affected: string[] = [];
  for (const cardId of cardIds) {
    const card = await getCardById(cardId);
    if (!card) continue;
    const nextIds = addCollectionToCardIds(card.collectionIds, collectionId, collections);
    if (
      nextIds.length === card.collectionIds.length &&
      nextIds.every((id) => card.collectionIds.includes(id))
    ) {
      continue;
    }
    await updateCardPayload(cardId, { collectionIds: nextIds });
    affected.push(cardId);
  }
  return affected;
}

export async function bulkRemoveFromCollection(
  cardIds: readonly string[],
  collectionId: string
): Promise<string[]> {
  const saved = await applySelection({ kind: 'collection', id: collectionId, selected: false, cardIds: [...cardIds] });
  if (saved) return saved;
  const collections = await getAllCollections();
  const affected: string[] = [];
  for (const cardId of cardIds) {
    const card = await getCardById(cardId);
    if (!card || !card.collectionIds.includes(collectionId)) continue;
    await updateCardPayload(cardId, {
      collectionIds: removeCollectionFromCardIds(card.collectionIds, collectionId, collections)
    });
    affected.push(cardId);
  }
  return affected;
}

export async function bulkToggleCollectionForCards(
  cardIds: readonly string[],
  collectionId: string,
  nextSelected: boolean
): Promise<string[]> {
  if (nextSelected) return bulkAddToCollection(cardIds, collectionId);
  return bulkRemoveFromCollection(cardIds, collectionId);
}

export async function bulkAddTagToCards(
  cardIds: readonly string[],
  tagId: string
): Promise<string[]> {
  const saved = await applySelection({ kind: 'tag', id: tagId, selected: true, cardIds: [...cardIds] });
  if (saved) return saved;
  const affected: string[] = [];
  for (const cardId of cardIds) {
    const card = await getCardById(cardId);
    if (!card || card.tagIds.includes(tagId)) continue;
    await updateCardPayload(cardId, { tagIds: [...card.tagIds, tagId] });
    affected.push(cardId);
  }
  return affected;
}

export async function bulkRemoveTagFromCards(
  cardIds: readonly string[],
  tagId: string
): Promise<string[]> {
  const saved = await applySelection({ kind: 'tag', id: tagId, selected: false, cardIds: [...cardIds] });
  if (saved) return saved;
  const affected: string[] = [];
  for (const cardId of cardIds) {
    const card = await getCardById(cardId);
    if (!card || !card.tagIds.includes(tagId)) continue;
    await updateCardPayload(cardId, {
      tagIds: card.tagIds.filter((id) => id !== tagId)
    });
    affected.push(cardId);
  }
  return affected;
}

export async function bulkToggleTagForCards(
  cardIds: readonly string[],
  tagId: string,
  nextSelected: boolean
): Promise<string[]> {
  if (nextSelected) return bulkAddTagToCards(cardIds, tagId);
  return bulkRemoveTagFromCards(cardIds, tagId);
}

export type BulkCollectionState = 'none' | 'some' | 'all';

export function resolveBulkCollectionState(
  cardIds: readonly string[],
  cardsById: ReadonlyMap<string, { collectionIds: string[] }>,
  collectionId: string
): BulkCollectionState {
  if (cardIds.length === 0) return 'none';
  let withCollection = 0;
  for (const cardId of cardIds) {
    const card = cardsById.get(cardId);
    if (card?.collectionIds.includes(collectionId)) withCollection += 1;
  }
  if (withCollection === 0) return 'none';
  if (withCollection === cardIds.length) return 'all';
  return 'some';
}

export type BulkTagState = 'none' | 'some' | 'all';

export function resolveBulkTagState(
  cardIds: readonly string[],
  cardsById: ReadonlyMap<string, { tagIds: string[] }>,
  tagId: string
): BulkTagState {
  if (cardIds.length === 0) return 'none';
  let withTag = 0;
  for (const cardId of cardIds) {
    const card = cardsById.get(cardId);
    if (card?.tagIds.includes(tagId)) withTag += 1;
  }
  if (withTag === 0) return 'none';
  if (withTag === cardIds.length) return 'all';
  return 'some';
}

export function unionCollectionIdsForCards(
  cardIds: readonly string[],
  cardsById: ReadonlyMap<string, { collectionIds: string[] }>
): string[] {
  const union = new Set<string>();
  for (const cardId of cardIds) {
    const card = cardsById.get(cardId);
    if (!card) continue;
    for (const id of card.collectionIds) union.add(id);
  }
  return [...union];
}
