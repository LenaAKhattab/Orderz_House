#!/usr/bin/env node
/**
 * Refuses files that must never be in Git: uploads, databases and dumps, credentials, QA scratch, archives.
 *   node scripts/security/check-tracked-files.mjs            every tracked file (CI)
 *   node scripts/security/check-tracked-files.mjs --staged   staged files only (pre-commit hook)
 * Prints the path and the rule only, never the matched value.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 8 * 1024 * 1024;

export const PATH_RULES = [
  ["uploads", /(^|\/)uploads\//i],
  ["temporary QA files", /(^|\/)\.tmp\/|(^|\/)_tmp[^/]*$|(^|\/)(playwright-report|test-results)\//i],
  ["database files or dumps", /(^|\/)(PG_VERSION|pg_wal|pg_control|postmaster\.pid)(\/|$)|\.(dump|sqlite3?|bak|mdb)$|\.sql\.(gz|zip)$|^(?!backend\/sql\/).*(dump|backup)[^/]*\.sql$/i],
  ["environment file", /(^|\/)\.env(\.(?!.*example$)[^/]*)?$/i],
  ["credential file", /\.(pem|p8|p12|pfx|jks|keystore|mobileprovision|key)$|(^|\/)id_(rsa|ed25519|ecdsa)$|service[-_]?account[^/]*\.json$|firebase-adminsdk[^/]*\.json$|(^|\/)(google-services\.json|GoogleService-Info\.plist|key\.properties)$/i],
  ["app package or archive", /\.(apk|aab|ipa|zip|rar|7z|tar|tgz)$/i],
];

const B = "[^A-Za-z0-9_]";
export const CONTENT_RULES = [
  ["Stripe key", new RegExp(`(^|${B})[sr]k_(live_[0-9A-Za-z]{16,}|test_[0-9A-Za-z]{40,})`)],
  ["Stripe webhook secret", /whsec_[0-9A-Za-z]{30,}/],
  ["private key", /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----(\\n|\s)+[A-Za-z0-9+/]{40}/],
  ["Google key", /AIza[0-9A-Za-z_-]{35}|GOCSPX-[0-9A-Za-z_-]{20,}/],
  ["GitHub token", /(ghp|gho|ghs)_[0-9A-Za-z]{36}|github_pat_[0-9A-Za-z_]{50,}/],
  ["AWS key", /AKIA[0-9A-Z]{16}/],
  ["Neon database password", /npg_[0-9A-Za-z]{10,}/],
  ["Resend key", /(^|[^A-Za-z0-9_])re_[0-9A-Za-z]{8}_[0-9A-Za-z]{20,}/],
  ["Cloudinary URL", /cloudinary:\/\/\d{6,}:[^@\s"'$<{]{16,}@/],
];

export const pathProblem = (path) => PATH_RULES.find(([, re]) => re.test(path))?.[0] || null;
export const contentProblem = (text) => CONTENT_RULES.find(([, re]) => re.test(text))?.[0] || null;

function git(args, input) {
  return execFileSync("git", args, { input, maxBuffer: 1024 * 1024 * 1024 });
}

/** @returns {{ path: string, rule: string }[]} */
export function findProblems({ staged = false } = {}) {
  const list = staged
    ? git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    : git(["ls-files", "-z"]);
  const files = list.toString("utf8").split("\0").filter(Boolean);
  const problems = [];
  const readable = [];
  for (const path of files) {
    const rule = pathProblem(path);
    if (rule) problems.push({ path, rule });
    else readable.push(path);
  }
  // One cat-file process reads every blob from the index: exactly what would be published.
  const out = git(["cat-file", "--batch"], readable.map((p) => `:${p}`).join("\n") + "\n");
  let at = 0;
  for (const path of readable) {
    const eol = out.indexOf(10, at);
    const header = out.toString("utf8", at, eol);
    const size = Number(header.split(" ")[2]);
    at = eol + 1;
    if (!Number.isFinite(size)) continue;
    const body = out.subarray(at, at + size);
    at += size + 1;
    if (size > MAX_BYTES) problems.push({ path, rule: "file larger than 8 MB" });
    else if (!body.subarray(0, 8000).includes(0)) {
      const rule = contentProblem(body.toString("latin1"));
      if (rule) problems.push({ path, rule });
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const problems = findProblems({ staged: process.argv.includes("--staged") });
  for (const { path, rule } of problems.slice(0, 50)) console.error(`BLOCKED  ${rule}: ${path}`);
  if (problems.length) {
    console.error(`\n${problems.length} file(s) must not be in Git. Unstage with: git restore --staged <file>`);
    process.exit(1);
  }
  console.log("tracked files: OK");
}
