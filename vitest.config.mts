import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  // `tsconfig.json` uses `jsx: preserve` for Next's compiler; Vite must
  // transform TSX itself when a test imports a server component.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: { "@": root },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The DB fixtures share a single local Postgres instance and use
    // transaction-scoped role simulation; parallel files would race on the
    // same seed rows and on temporary fixture inserts.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
