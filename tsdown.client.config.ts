import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { "web-client": "src/web/client.ts" },
  format: "esm",
  target: "es2022",
  platform: "browser",
  outDir: "dist",
  clean: false,
  minify: true,
  dts: false,
  deps: { alwaysBundle: [/.*/], onlyBundle: false },
  outputOptions: { codeSplitting: false },
});
