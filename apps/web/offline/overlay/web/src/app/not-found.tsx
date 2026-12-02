import type { Metadata } from "next";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <main className="w-full max-w-sm">
        <p className="text-lg font-bold tracking-tight">Crosswalk</p>
        <h1 className="mt-4 text-2xl font-bold tracking-tight">There is no page here</h1>
        <p className="mt-2 text-mute">
          Use the link the crosswalk command opened, or run it again in your data folder.
        </p>
      </main>
    </div>
  );
}
