#!/usr/bin/env node
// Pre-publish scan of the files `git add -A` would stage (plus anything already tracked).
// Usage: node scripts/scan-secrets.mjs [--verbose]
// Exit 0 when no unreviewed hit remains, 1 otherwise. Hits print as file:line type first4, never full values.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const verbose = process.argv.includes("--verbose");
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 26 });
const files = [...new Set([
  ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ...git("ls-files").split("\n"),
].filter(Boolean))].sort();

const FORBIDDEN = /(\.sqlite\d?($|[.-])|\.db$|\.bak$|-wal$|-shm$|\.pem$|\.key$|\.p12$|\.pfx$|\.har$|trace\.zip$|(^|\/)\.env($|\.(?!example$))|\.log$|(^|\/)id_(rsa|ed25519|ecdsa))/i;

// Secret patterns. `type` is what gets reported.
const SECRETS = [
  ["account-token", /mt_[A-Za-z0-9_-]{43}/g],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["jwt", /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ["aws-key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["gcp-key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["github-token", /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})/g],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["slack-webhook", /hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g],
  ["openai/anthropic-key", /\bsk-(ant-)?[A-Za-z0-9_-]{20,}/g],
  ["stripe-key", /\b[rs]k_(live|test)_[A-Za-z0-9]{16,}/g],
  ["bearer", /\bBearer\s+(?!\$\{|["'`]|<)[A-Za-z0-9._~+/=-]{16,}/g],
  ["url-credentials", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`]+:[^\s/@"'`]+@[^\s"'`]+/gi],
  ["assignment", /\b(password|passwd|secret|token|api[_-]?key|apikey|authorization|client[_-]?secret|access[_-]?key)\w*["']?\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/gi],
  ["env-line", /^\s*(export\s+)?[A-Z][A-Z0-9_]*(PASSWORD|SECRET|TOKEN|KEY)[A-Z0-9_]*=(\S+)/gm],
];
// Personal / internal data patterns.
const PRIVATE = [
  ["abs-user-path", /\/(Users|home)\/[A-Za-z0-9._@-]+/g],
  ["email", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ["employer/internal", /\b(m10s|schibsted(?![- ]grotesk|\s+\d+\s*px)|vend\.(no|com)|vendhq|finn\.no|adevinta|\.internal\b|\.corp\b|(?<!\.env)\.local\b|atlassian\.net|slack\.com\/archives|jira\.)/gi],
  ["ipv4", /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g],
];

// Reviewed by hand. Each entry: [file regex, type, value regex]. Keep tight; widen only after reading the hit.
const ALLOW = [
  [/\.(test|spec)\.ts$|^e2e\/|testing\//, "assignment", /^[a-z]+-(pass|secret)$/], // fake fixture passwords like "secret-pass"
  [/^apps\/web\/src\/app\/Welcome\.tsx$/, "assignment", /^(new|current)-password$/], // autocomplete attribute values
  [/^apps\/web\/src\/app\/session\.ts$/, "assignment", /^maptap\.token$/], // localStorage key name, not a value
  [/^apps\/api\/scripts\/build-regions\.ts$/, "high-entropy", /[0-9a-f]{40,}/], // sha256 of public geoBoundaries snapshot
  [/.*/, "ipv4", /^(127\.0\.0\.1|0\.0\.0\.0)$/],
  [/.*/, "email", /@(example\.(com|org)|test)$/i],
];
const allowed = (file, type, value) => ALLOW.some(([f, t, v]) => t === type && f.test(file) && v.test(value));

// Long base64/hex blobs and high-entropy strings outside lockfile integrity and data files.
const BLOB = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
const entropy = (s) => {
  const m = new Map();
  for (const c of s) m.set(c, (m.get(c) ?? 0) + 1);
  let e = 0;
  for (const n of m.values()) e -= (n / s.length) * Math.log2(n / s.length);
  return e;
};
const isDataFile = (f) => /^apps\/api\/data\/.*\.json$/.test(f);

const SELF = "scripts/scan-secrets.mjs";
const hits = [];
const forbidden = [];
const binaries = [];
let totalBytes = 0;
const sizes = [];
const mask = (v) => v.slice(0, 4) + "…";

for (const f of files) {
  let buf;
  try { buf = readFileSync(f); } catch { continue; } // deleted since listing
  totalBytes += buf.length;
  sizes.push([buf.length, f]);
  if (FORBIDDEN.test(f)) forbidden.push(f);
  const binary = buf.subarray(0, 8000).includes(0) || /\.(png|jpe?g|webp|gif|ico|zip|sqlite|bak)$/i.test(f);
  if (binary) binaries.push(f);
  const text = buf.toString(binary ? "latin1" : "utf8");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (line.length > 20000 && isDataFile(f)) { /* minified data: still pattern-scanned below */ }
    const patterns = f === SELF ? SECRETS : [...SECRETS, ...PRIVATE]; // this file names the patterns it hunts
    for (const [type, re] of patterns) {
      for (const m of line.matchAll(re)) {
        const value = m[2] && type === "assignment" ? m[2] : m[3] && type === "env-line" ? m[3] : m[0];
        if (allowed(f, type, value)) continue;
        hits.push({ f, line: i + 1, type, v: value });
      }
    }
    if (binary || isDataFile(f) || f === "package-lock.json") return;
    for (const m of line.matchAll(BLOB)) {
      const s = m[0];
      if (/^[a-z0-9/_-]+$/i.test(s) && /\//.test(s) && !/[0-9]/.test(s)) continue; // paths
      if (/^[a-z-]+$/i.test(s) || /^[a-z_]+$/i.test(s)) continue; // identifiers
      if (s.split(/[/_.-]/).every((seg) => seg.length <= 20)) continue; // file names, slugs, path segments
      if (entropy(s) < 4.2 || allowed(f, "high-entropy", s)) continue;
      hits.push({ f, line: i + 1, type: "high-entropy", v: s });
    }
  });
}

sizes.sort((a, b) => b[0] - a[0]);
const mb = (n) => (n / 1048576).toFixed(2) + " MB";
console.log(`files scanned: ${files.length}, total ${mb(totalBytes)}`);
console.log("largest:"); sizes.slice(0, 15).forEach(([n, f]) => console.log(`  ${mb(n)}  ${f}`));
const big = sizes.filter(([n]) => n > 25 * 1048576);
console.log(`over 25 MB: ${big.length ? big.map(([, f]) => f).join(", ") : "none"}`);
console.log(`binary files: ${binaries.length ? binaries.join(", ") : "none"}`);
console.log(`forbidden file types: ${forbidden.length ? forbidden.join(", ") : "none"}`);
const byType = {};
for (const h of hits) (byType[h.type] ??= []).push(h);
for (const [type, hs] of Object.entries(byType)) {
  console.log(`${type}: ${hs.length}`);
  for (const h of verbose ? hs : hs.slice(0, 40)) console.log(`  ${h.f}:${h.line} ${mask(h.v)}`);
}
if (verbose) console.log("files:\n" + files.map((f) => "  " + f).join("\n"));
process.exit(forbidden.length || big.length || hits.length ? 1 : 0);
