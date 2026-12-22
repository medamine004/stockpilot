import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  test: {
    globals: true,
    environment: "node",
    setupFiles: ["./src/web/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "server/**/*.test.ts"],
    coverage: { include: ["src/domain/**", "src/sync/**", "server/**"], exclude: ["**/*.test.ts", "server/main.ts", "src/sync/fixtures.ts"] },
  },
});
