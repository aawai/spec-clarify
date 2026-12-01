import { copyFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: ["src/index.ts", "src/server.ts", "src/cli.ts"],
    format: "esm",
    target: "node24",
    platform: "node",
    dts: { entry: ["src/index.ts", "src/server.ts"] },
    clean: true,
    sourcemap: true,
    hooks: {
      async "build:done"() {
        const uiSdkCss = createRequire(import.meta.url).resolve("@ui-sdk/core/web.css");
        await copyFile(uiSdkCss, resolve("dist/ui-sdk.css"));
        const mod = (await import(
          `${pathToFileURL(resolve("dist/index.mjs")).href}?t=${Date.now()}`
        )) as { buildConfigJsonSchema: () => Record<string, unknown> };
        const schema = `${JSON.stringify(mod.buildConfigJsonSchema(), null, 2)}\n`;
        await writeFile(resolve("dist/config.schema.json"), schema);
      },
    },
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
