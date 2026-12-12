// SPDX-License-Identifier: AGPL-3.0-only
// Every hand-written source file starts with the license's SPDX header
// (CONTRIBUTING.md). Lists the tracked files that don't; `--fix` adds it.
// Left out: config files, patched third-party code, generated files and
// test fixtures.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const ID = "SPDX-License-Identifier: AGPL-3.0-only";
const SOURCE = /\.(ts|tsx|js|mjs|css|swift|kt)$/;
const SKIP = [
  /(^|\/)node_modules\//,
  /^mobile\/(ios|android)\//,
  /(^|\/)[^/]+\.config\.(ts|js|mjs)$/,
  /^mobile\/patches\//,
  /^mobile\/src\/db\/migrations\.ts$/,
  /(^|\/)fixtures\//,
  /^docs\//,
];

const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => (SOURCE.test(f) || /^web\/site\/.*\.html$/.test(f)) && !SKIP.some((re) => re.test(f)));

/** The file with the header in its comment style, after a shebang or doctype. */
function withHeader(file, text) {
  if (file.endsWith(".html")) return text.replace(/^(<!doctype html>\n)?/i, (d) => `${d}<!-- ${ID} -->\n`);
  if (file.endsWith(".css")) return `/* ${ID} */\n${text}`;
  return text.replace(/^(#!.*\n)?/, (s) => `${s}// ${ID}\n`);
}

const fix = process.argv.includes("--fix");
const missing = files.filter((f) => !readFileSync(f, "utf8").split("\n", 4).some((l) => l.includes(ID)));
for (const f of missing) {
  if (fix) writeFileSync(f, withHeader(f, readFileSync(f, "utf8")));
  else console.error(`No SPDX header: ${f}`);
}
if (missing.length && !fix) {
  console.error(`\n${missing.length} file(s) without "${ID}". Run: pnpm run spdx:fix`);
  process.exit(1);
}
if (fix && missing.length) console.log(`Added the header to ${missing.length} file(s).`);
