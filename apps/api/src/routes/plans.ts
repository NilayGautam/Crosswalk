import { emptyPlan, putPlanBodySchema, type StoredPlan } from "@crosswalk/contract";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Database } from "../db/client";
import { project, projectPlan } from "../db/schema";
import type { ProjectEvents } from "../events";

type Env = { Variables: { userId: string } };

/**
 * A project's Plan. Mounted inside the signed-in API, so every request here
 * already has a session and, when it changes something, a trusted origin.
 */
export function planRoutes({ db, events }: { db: Database; events: ProjectEvents }) {
  const routes = new Hono<Env>();

  async function ownedProject(userId: string, projectId: string) {
    const rows = await db
      .select({ id: project.id, createdAt: project.createdAt })
      .from(project)
      .where(and(eq(project.id, projectId), eq(project.userId, userId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async function storedPlan(owned: { id: string; createdAt: Date }): Promise<StoredPlan> {
    const [row] = await db
      .select()
      .from(projectPlan)
      .where(eq(projectPlan.projectId, owned.id))
      .limit(1);
    if (row === undefined) {
      return { plan: emptyPlan(), revision: 0, updatedAt: owned.createdAt.toISOString() };
    }
    return { plan: row.plan, revision: row.revision, updatedAt: row.updatedAt.toISOString() };
  }

  routes.get("/projects/:projectId/plan", async (c) => {
    const owned = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    return c.json(await storedPlan(owned));
  });

  // A save names the revision it was made on. Only a save on the current
  // revision is kept, so two open tabs cannot silently overwrite each other.
  routes.put("/projects/:projectId/plan", async (c) => {
    const owned = await ownedProject(c.get("userId"), c.req.param("projectId"));
    if (owned === null) {
      return c.json({ error: "That project does not exist." }, 404);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const parsed = putPlanBodySchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue !== undefined && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return c.json({ error: `${where}${issue?.message ?? "The plan is not valid."}` }, 400);
    }
    const { plan, revision } = parsed.data;
    const now = new Date();
    const saved =
      revision === 0
        ? await db
            .insert(projectPlan)
            .values({ projectId: owned.id, plan, revision: 1, updatedAt: now })
            .onConflictDoNothing()
            .returning()
        : await db
            .update(projectPlan)
            .set({ plan, revision: revision + 1, updatedAt: now })
            .where(and(eq(projectPlan.projectId, owned.id), eq(projectPlan.revision, revision)))
            .returning();
    const row = saved[0];
    if (row === undefined) {
      return c.json(
        {
          error: "The plan was changed somewhere else first.",
          current: await storedPlan(owned),
        },
        409,
      );
    }
    events.publish(owned.id);
    const stored: StoredPlan = {
      plan: row.plan,
      revision: row.revision,
      updatedAt: row.updatedAt.toISOString(),
    };
    return c.json(stored);
  });

  return routes;
}
