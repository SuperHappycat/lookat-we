import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    worker: "src/worker.ts",
  },
  format: ["esm"],
  dts: true,
  splitting: false,
  clean: true,
  target: "es2020",
  platform: "browser",
  sourcemap: true,
});
