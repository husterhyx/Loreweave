import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    // Exercise the actual stylesheet imported by the lazy story graph.
    css: { include: [/branchStructure\.css$/, /branches\.css$/] },
    reporters: ["default"],
  },
});
