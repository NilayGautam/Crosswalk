import {
  type CardColumn,
  liveColumns,
  type PlanReader,
  type ReviewedPairs,
} from "@crosswalk/contract";

/** A card that could hold reviewed pairs: any card with at least two columns, a near and a far name. */
export interface PairsCard {
  id: string;
  name: string;
  columns: CardColumn[];
}

/** The cards that can hold reviewed pairs, as they stand after all their steps, in canvas order. */
export function pairsCards(reader: PlanReader): PairsCard[] {
  return reader.cards
    .map((info) => ({
      id: info.card.id,
      name: info.name,
      columns: liveColumns(reader.final(info.card.id)),
    }))
    .filter((card) => card.columns.length >= 2);
}

/**
 * The reviewed pairs a name match starts with when the person turns them on:
 * the first card that is not one of the two being matched, or one of them
 * when there is no other, its first column as the near names, its second as
 * the far names, and no verdict column, so every pair is the same until a
 * verdict column is chosen. Null when no card has two columns.
 */
export function startReviewed(
  cards: readonly PairsCard[],
  matched: readonly string[],
): ReviewedPairs | null {
  const card = cards.find((item) => !matched.includes(item.id)) ?? cards[0];
  const [near, far] = card?.columns ?? [];
  if (card === undefined || near === undefined || far === undefined) {
    return null;
  }
  return { cardId: card.id, nearColumn: near.id, farColumn: far.id, verdictColumn: null };
}

/** The reviewed pairs moved to another card, keeping its columns' places where it has them. */
export function moveReviewed(reviewed: ReviewedPairs, card: PairsCard): ReviewedPairs {
  const ids = card.columns.map((column) => column.id);
  const keep = (columnId: string, fallback: string) =>
    ids.includes(columnId) ? columnId : fallback;
  const [near = "", far = ""] = ids;
  return {
    cardId: card.id,
    nearColumn: keep(reviewed.nearColumn, near),
    farColumn: keep(reviewed.farColumn, far),
    verdictColumn:
      reviewed.verdictColumn !== null && ids.includes(reviewed.verdictColumn)
        ? reviewed.verdictColumn
        : null,
  };
}
