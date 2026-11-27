"use client";

import type { ProjectFolder } from "@crosswalk/contract/folder";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

/**
 * Whether the `crosswalk` command of the project's folder is running. The
 * server tells an open canvas when the folder connects or disconnects, and
 * `signal` counts those messages on the canvas's event stream.
 */
export function FolderStatus({ projectId, signal }: { projectId: string; signal: number }) {
  const [folder, setFolder] = useState<ProjectFolder | null>(null);

  useEffect(() => {
    if (signal === 0) {
      return;
    }
    // A slower, older answer must not replace a newer one.
    let current = true;
    api
      .projectFolder(projectId)
      .then((answer) => {
        if (current) {
          setFolder(answer);
        }
      })
      .catch(() => {
        // A project that is gone is reported by the canvas itself.
      });
    return () => {
      current = false;
    };
  }, [projectId, signal]);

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
