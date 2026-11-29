"use client";

/**
 * Whether the canvas's `crosswalk` command is running and connected, which
 * the session says, and the data folder it runs in.
 */
export function FolderStatus({
  connected,
  folderName,
}: {
  connected: boolean;
  folderName: string;
}) {
  return (
    <p className="flex min-w-0 items-baseline gap-1.5 text-sm" role="status">
      {connected ? (
        <>
          <span className="shrink-0 text-ink">Folder connected:</span>
          <span className="min-w-0 truncate font-mono font-bold" title={folderName}>
            {folderName}
          </span>
        </>
      ) : (
        <span className="text-mute">Command not connected</span>
      )}
    </p>
  );
}
