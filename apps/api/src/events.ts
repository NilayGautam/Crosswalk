/**
 * What changed in a project: its datasets, whether its folder's command is
 * connected, or the state of an estimate or run. Each is sent to an open canvas as an event of the same name.
 */
export type ProjectEvent = "datasets" | "folder" | "runs";

type Listener = (event: ProjectEvent) => void;

/**
 * Tells every open canvas of a project what changed. It lives in memory,
 * which is enough while one server process serves everyone.
 */
export class ProjectEvents {
  private readonly listeners = new Map<string, Set<Listener>>();

  subscribe(projectId: string, listener: Listener): () => void {
    let set = this.listeners.get(projectId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(projectId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(projectId);
      if (current === undefined) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(projectId);
      }
    };
  }

  publish(projectId: string, event: ProjectEvent = "datasets"): void {
    for (const listener of this.listeners.get(projectId) ?? []) {
      listener(event);
    }
  }

  listenerCount(projectId: string): number {
    return this.listeners.get(projectId)?.size ?? 0;
  }
}
