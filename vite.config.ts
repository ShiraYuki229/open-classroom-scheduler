/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Lets the dev server and tests keep their caches off a slow or read-mostly project disk.
const cacheDir = process.env.VITE_CACHE_DIR;

export default defineConfig({
  plugins: [react()],
  ...(cacheDir ? { cacheDir } : {}),
  server: { fs: { strict: false } },
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
