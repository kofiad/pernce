// SPDX-License-Identifier: AGPL-3.0-only
// The checks deploy-store-app.mjs makes, apart from it so the tests can run
// them (test/deploy-checks.test.ts).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint } from "./well-known.mjs";

/** The sync server pernce.com's app must use (build-store-app.mjs sets it). */
export const SYNC_URL = "https://api.pernce.com";

/** What a deploy can't go without, and what is lost when it's missing. */
const REQUIRED = {
  GOOGLE_WEB_CLIENT_ID: "Google Drive backups would disappear from the site",
  ANDROID_CERT_SHA256: "passkeys would stop working on Android",
};

const list = (v) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** The required settings: the shell's (`env`), else the file's (`file`).
 * Throws, naming every problem, if one is missing or malformed. */
export function deploySettings(env, file) {
  const settings = {};
  const problems = [];
  for (const [name, loss] of Object.entries(REQUIRED)) {
    // Set but empty in the shell counts as missing, not as "use the file".
    const value = (env[name] ?? file[name] ?? "").trim();
    if (value) settings[name] = value;
    else problems.push(`${name} is not set: ${loss}. Set it in web/pernce.com.env.`);
  }
  const id = settings.GOOGLE_WEB_CLIENT_ID;
  if (id && !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id)) problems.push(`GOOGLE_WEB_CLIENT_ID "${id}" isn't an OAuth client ID.`);
  if (id?.includes("e2etest")) problems.push(`GOOGLE_WEB_CLIENT_ID "${id}" is the browser tests' value.`);
  try {
    if (settings.ANDROID_CERT_SHA256) list(settings.ANDROID_CERT_SHA256).forEach(fingerprint);
  } catch (e) {
    problems.push(e.message);
  }
  if (problems.length) throw new Error(problems.join("\n"));
  return settings;
}

/** The Cloudflare account to deploy to: CLOUDFLARE_ACCOUNT_ID, else the
 * login's only account. Never a guess between several. */
export function pickAccount(accounts, wanted) {
  const names = accounts.map((a) => `  ${a.id}  ${a.name}`).join("\n");
  if (wanted) {
    const found = accounts.find((a) => a.id === wanted);
    if (!found) throw new Error(`CLOUDFLARE_ACCOUNT_ID ${wanted} isn't one of this login's accounts:\n${names}`);
    return found;
  }
  if (accounts.length === 0) throw new Error("This Cloudflare login has no account.");
  if (accounts.length > 1) throw new Error(`This login has several Cloudflare accounts. Export CLOUDFLARE_ACCOUNT_ID with the right one:\n${names}`);
  return accounts[0];
}

/** Every value the export's scripts carry for one app config setting. */
function baked(scripts, name) {
  const re = new RegExp(`${name}\\\\*":\\\\*"([^"\\\\]*)`, "g");
  return [...new Set(scripts.flatMap((s) => [...s.matchAll(re)].map((m) => m[1])))];
}

function readScripts(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(dir, f), "utf8"));
}

/** Throws unless the build in `out` (public-store/) carries exactly these
 * settings: Metro can bake in an old app config from its cache. */
export function checkBuild(out, settings, host) {
  const problems = [];
  const scripts = readScripts(join(out, "app", "_expo"));
  const expect = (name, value) => {
    const found = baked(scripts, name);
    if (found.length !== 1 || found[0] !== value) problems.push(`The app's ${name} is ${found.join(", ") || "missing"}, not ${value}.`);
  };
  expect("syncUrl", SYNC_URL);
  expect("googleWebClientId", settings.GOOGLE_WEB_CLIENT_ID);
  const rpIds = baked(scripts, "passkeyRpId");
  if (rpIds.length !== 1 || !(host === rpIds[0] || host.endsWith(`.${rpIds[0]}`))) {
    problems.push(`The app's passkeyRpId is ${rpIds.join(", ") || "missing"}, which ${host} can't use.`);
  }

  const wellKnown = join(out, ".well-known");
  if (!existsSync(join(wellKnown, "apple-app-site-association"))) problems.push("apple-app-site-association is missing.");
  const links = join(wellKnown, "assetlinks.json");
  if (!existsSync(links)) problems.push("assetlinks.json is missing.");
  else {
    const prints = JSON.parse(readFileSync(links, "utf8")).flatMap((l) => l.target.sha256_cert_fingerprints);
    for (const print of list(settings.ANDROID_CERT_SHA256).map(fingerprint)) {
      if (!prints.includes(print)) problems.push(`assetlinks.json lacks the fingerprint ${print}.`);
    }
  }
  if (problems.length) throw new Error(problems.join("\n"));
}
