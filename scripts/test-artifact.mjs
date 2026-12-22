import { spawnSync } from "node:child_process";

// Each check needs its own process. In particular the help exporter owns a
// temporary projects root, independent of the full desktop integration suite.
const tests = new Map([
  ["help", "project_store::bundled_help::verified_backup"],
  ["signature", "updates::tests::signed_bundle"],
]);
const [, , kind, mode, ...rest] = process.argv;
const test = tests.get(kind);
if (!test || (mode !== undefined && mode !== "--release") || rest.length) {
  throw new Error("Usage: node scripts/test-artifact.mjs <help|signature> [--release]");
}

// Reuse release dependencies on tags without optimizing the large test harness.
// This override is local to cargo test and never affects the packaged app.
const profile = mode === "--release" ? [
  "--release", "--features", "tauri/custom-protocol",
  "--config", "profile.release.package.loreweave.opt-level=0",
] : [];
const result = spawnSync("cargo", [
  "test", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--lib", ...profile,
  test, "--", "--ignored", "--exact", "--nocapture", "--color", "never",
], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
if (result.error) throw result.error;
process.stdout.write(result.stdout);
// Cargo exits successfully even when a renamed test matches nothing.
if (result.status !== 0 || !result.stdout.includes("test result: ok. 1 passed;")) {
  throw new Error(`Expected exactly one passing artifact check (${test})`);
}
