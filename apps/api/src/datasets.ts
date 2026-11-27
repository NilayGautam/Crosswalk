import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  CARD_WIDTH,
  cardHeight,
  type Dataset,
  type DatasetCard,
  placeCards,
} from "@crosswalk/contract";
import { and, eq } from "drizzle-orm";
import type { Database } from "./db/client";
import { dataset, project } from "./db/schema";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

type DatasetRow = typeof dataset.$inferSelect;

/** The project, when it exists and belongs to the user. */
export async function ownedProject(db: Database, userId: string, projectId: string) {
  const rows = await db
    .select()
    .from(project)
    .where(and(eq(project.id, projectId), eq(project.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export function toDataset(row: DatasetRow): Dataset {
  return {
    id: row.id,
    projectId: row.projectId,
    key: row.key,
    name: row.name,
    path: row.path,
    sheet: row.sheet,
    format: row.format,
    rowCount: row.rowCount,
    profiledRows: row.profiledRows,
    columns: row.columns,
    x: row.x,
    y: row.y,
    confidential: row.confidential,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** True when the stored dataset already says everything the card says. */
export function sameCard(row: DatasetRow, card: DatasetCard): boolean {
  return (
    row.key === card.key &&
    row.name === card.name &&
    row.path === card.path &&
    row.sheet === card.sheet &&
    row.format === card.format &&
    row.rowCount === card.rowCount &&
    row.profiledRows === card.profiledRows &&
    isDeepStrictEqual(row.columns, card.columns)
  );
}

/**
 * Puts cards on a project's canvas. A dataset the project already has keeps
 * its place and is updated, and a new one gets a free spot. Each card is
 * marked confidential exactly when its key is in `confidentialKeys`.
 */
export async function upsertDatasets(
  tx: Transaction,
  projectId: string,
  cards: DatasetCard[],
  confidentialKeys: ReadonlySet<string>,
): Promise<{ added: number; updated: number }> {
  const existing = await tx.select().from(dataset).where(eq(dataset.projectId, projectId));
  const byKey = new Map(existing.map((row) => [row.key, row]));
  const fresh = cards.filter((card) => !byKey.has(card.key));
  const spots = placeCards(
    existing.map((row) => ({
      x: row.x,
      y: row.y,
      width: CARD_WIDTH,
      height: cardHeight(row.columns.length),
    })),
    fresh.map((card) => cardHeight(card.columns.length)),
  );
  const now = new Date();
  let added = 0;
  let updated = 0;
  for (const card of cards) {
    const current = byKey.get(card.key);
    const values = {
      name: card.name,
      path: card.path,
      sheet: card.sheet,
      format: card.format,
      rowCount: card.rowCount,
      profiledRows: card.profiledRows,
      columns: card.columns,
      confidential: confidentialKeys.has(card.key),
      updatedAt: now,
    };
    if (current !== undefined) {
      await tx.update(dataset).set(values).where(eq(dataset.id, current.id));
      updated += 1;
      continue;
    }
    const spot = spots[added];
    if (spot === undefined) {
      throw new Error("A new dataset has no position.");
    }
    await tx.insert(dataset).values({
      id: randomUUID(),
      projectId,
      key: card.key,
      x: spot.x,
      y: spot.y,
      createdAt: now,
      ...values,
    });
    added += 1;
  }
  await tx.update(project).set({ updatedAt: now }).where(eq(project.id, projectId));
  return { added, updated };
}
