import { mkdir } from "node:fs/promises";
import { build } from "esbuild";

const builds = [
  ["src/cloudbase/api-entry.ts", "functions/homework-api/index.js"],
  ["src/cloudbase/cleanup-handler.ts", "functions/homework-cleanup/index.js"],
];

for (const [, outfile] of builds) {
  await mkdir(new URL(`../${outfile.slice(0, outfile.lastIndexOf("/"))}`, import.meta.url), {
    recursive: true,
  });
}

await Promise.all(builds.map(([entryPoint, outfile]) => build({
  entryPoints: [entryPoint],
  outfile,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  external: ["@cloudbase/js-sdk"],
  sourcemap: false,
  minify: false,
  logLevel: "info",
})));
