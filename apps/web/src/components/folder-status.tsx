"use client";

import type { ProjectFolder } from "@crosswalk/contract/folder";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

/**
 * Whether the `crosswalk` command of the project's folder is running. The
 * server tells an open canvas when the folder connects or disconnects.
 */
export function FolderStatus({ projectId }: { projectId: string }) {
  const [folder, setFolder] = useState<ProjectFolder | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    let current = true;
    const load = () => {
      const request = latest.current + 1;
      latest.current = request;
      api
        .projectFolder(projectId)
        .then((answer) => {
          // A slower, older answer must not replace a newer one.
          if (current && latest.current === request) {
            setFolder(answer);
          }
        })
        .catch(() => {
          // A project that is gone is reported by the canvas itself.
        });
    };
    const source = new EventSource(`/api/projects/${projectId}/events`);
    // A change missed while the connection was down is picked up on ready.
    source.addEventListener("ready", load);
    source.addEventListener("folder", load);
    return () => {
      current = false;
      source.close();
    };
  }, [projectId]);

  if (folder === null) {
    return null;
  }
  return (
    <p className="flex min-w-0 items-baseline gap-1.5 text-sm" role="status">
      {folder.connected ? (
        <>
          <span className="shrink-0 text-ink">Folder connected:</span>
          <span className="min-w-0 truncate font-mono font-bold" title={folder.folderName ?? ""}>
            {folder.folderName}
          </span>
        </>
      ) : (
        <span className="text-mute">No folder connected</span>
      )}
    </p>
  );
}
