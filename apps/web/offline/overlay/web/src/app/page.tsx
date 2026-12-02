/** The offline page has no home: a canvas opens from the link the crosswalk command opens. */
export default function OfflineHome() {
  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <main className="w-full max-w-md">
        <p className="text-lg font-bold tracking-tight">Crosswalk</p>
        <h1 className="mt-4 text-2xl font-bold tracking-tight">
          This page opens from your terminal
        </h1>
        <p className="mt-2 text-mute">
          Run <code className="font-mono">crosswalk</code> in a folder of data files and choose
          Offline. It opens your canvas here, on this computer only.
        </p>
      </main>
    </div>
  );
}
