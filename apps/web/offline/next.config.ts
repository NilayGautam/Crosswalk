import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// The repository root, so the bundler may follow the staged copy's links out to it.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  reactStrictMode: true,
  images: { unoptimized: true },
  skipTrailingSlashRedirect: true,
  turbopack: {
    root,
    resolveAlias: {
      "@crosswalk/contract": "../contract/src/index.ts",
      "@crosswalk/contract/folder": "../contract/src/folder.ts",
      "@crosswalk/contract/ai": "../contract/src/ai.ts",
      "@crosswalk/contract/canvas": "../contract/src/canvas.ts",
      "@crosswalk/contract/models": "../contract/src/models.ts",
    },
  },
};

export default config;
