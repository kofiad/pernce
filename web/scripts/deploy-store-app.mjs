// SPDX-License-Identifier: AGPL-3.0-only
// Deploys pernce.com, and stops before uploading if anything is off (#92):
//
//   pnpm --filter @pernce/web deploy:store-app             # the real thing
//   pnpm --filter @pernce/web deploy:store-app --dry-run   # all but the upload
//
// 1. The settings are there (pernce.com.env, or the shell).
// 2. The Cloudflare account is known (one account, or CLOUDFLARE_ACCOUNT_ID).
// 3. Builds with Metro's cache cleared, and checks what came out.
// 4. Runs the site's browser tests on that build.
// 5. Uploads, then checks the live site serves it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { checkBuild, deploySettings, pickAccount } from "./deploy-checks.mjs";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(web, "public-store");
const CONFIG = "wrangler.app.jsonc";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const step = (text) => console.log(`\n==> ${text}`);

async function main() {
  const unknown = args.filter((a) => a !== "--dry-run");
  if (unknown.length) throw new Error(`Unknown option: ${unknown.join(" ")}. The only one is --dry-run.`);

  const settings = deploySettings(process.env, parseEnv(readFileSync(join(web, "pernce.com.env"), "utf8")));
  const host = /"pattern":\s*"([^"]+)"/.exec(readFileSync(join(web, CONFIG), "utf8"))?.[1];
  if (!host) throw new Error(`${CONFIG} has no route to deploy to.`);

  const env = { ...process.env, ...settings, WRANGLER_SEND_METRICS: "false" };
  const run = (cmd, argv) => execFileSync(cmd, argv, { cwd: web, env, stdio: "inherit" });

  if (!dryRun) {
    const account = pickAccount(whoami(env), process.env.CLOUDFLARE_ACCOUNT_ID?.trim());
    env.CLOUDFLARE_ACCOUNT_ID = account.id;
    step(`Deploying ${host} to the Cloudflare account "${account.name}" (${account.id})`);
  }

  step("Building, with Metro's cache cleared");
  run("node", ["scripts/build-store-app.mjs", "--clear"]);
  checkBuild(out, settings, host);
  console.log("The build has the right settings.");

  step("Testing the build in a browser");
  run("pnpm", ["exec", "playwright", "test"]);

  step(dryRun ? "Dry run: not uploading" : "Uploading");
  run("pnpm", ["exec", "wrangler", "deploy", "-c", CONFIG, ...(dryRun ? ["--dry-run"] : [])]);
  if (dryRun) return;

  step(`Checking https://${host}`);
  await checkLive(`https://${host}`);
  console.log(`https://${host} serves this build.`);
}

function whoami(env) {
  try {
    const text = execFileSync("pnpm", ["exec", "wrangler", "whoami", "--json"], { cwd: web, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return JSON.parse(text).accounts ?? [];
  } catch {
    throw new Error("Not logged in to Cloudflare. Run `pnpm exec wrangler login` in web/.");
  }
}

/** The live files are the built ones. Tries for a minute: a new version takes
 * a moment to reach every Cloudflare location. app/sw.js names a hash of the
 * whole export, so it stands for the app's files. */
async function checkLive(origin) {
  const files = ["app/sw.js", ".well-known/assetlinks.json", ".well-known/apple-app-site-association"];
  let stale = files;
  for (let i = 0; i < 12; i++) {
    if (i) await new Promise((r) => setTimeout(r, 5_000));
    const same = await Promise.all(
      files.map(async (f) => {
        try {
          const res = await fetch(`${origin}/${f}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
          return res.ok && (await res.text()) === readFileSync(join(out, f), "utf8");
        } catch {
          return false;
        }
      }),
    );
    stale = files.filter((_, n) => !same[n]);
    if (!stale.length) return;
  }
  throw new Error(`Uploaded, but ${origin} doesn't serve this build's ${stale.join(", ")} yet. Check it by hand.`);
}

try {
  await main();
} catch (e) {
  // A command that failed has already printed why.
  console.error(`\nDeploy stopped. ${e.message}`);
  process.exit(1);
}
