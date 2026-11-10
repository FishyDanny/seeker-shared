import { defineConfig } from "vitest/config";

// Unit tests only. The three `test/*.live.mjs` suites drive the live site in a
// real browser and are run by hand with their own instructions.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
