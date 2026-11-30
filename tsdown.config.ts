import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: ["src/index.ts", "src/cli.ts"],
    format: "esm",
    target: "node24",
    platform: "node",
    dts: { entry: ["src/index.ts"] },
    clean: true,
    sourcemap: true,
  },
  {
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
  },
]);
