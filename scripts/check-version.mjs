import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const { version } = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const desktop = JSON.parse(execFileSync("cargo", [
  "metadata", "--format-version", "1", "--no-deps", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
], { encoding: "utf8" })).packages.find(p => p.name === "loreweave");
const lockedDesktop = read("src-tauri/Cargo.lock").split("[[package]]")
  .find(block => /^name = "loreweave"$/m.test(block));

assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(lock.version, version, "package-lock.json version");
assert.equal(lock.packages[""].version, version, "package-lock.json root version");
assert.equal(desktop?.version, version, "src-tauri/Cargo.toml version");
assert.equal(lockedDesktop?.match(/^version = "([^"]+)"$/m)?.[1], version, "src-tauri/Cargo.lock version");
assert.equal(JSON.parse(read("src-tauri/tauri.conf.json")).version, version, "tauri.conf.json version");
assert.ok(read("src-tauri/resources/help-project/project.json").startsWith(`帮助 ${version}｜`),
  "Run node scripts/update-bundled-help.mjs to refresh the help project");

if (process.env.GITHUB_EVENT_NAME === "push") {
  assert.equal(process.env.GITHUB_REF, `refs/tags/v${version}`, "Release tag");
  assert.ok(read(`docs/releases/${version}.md`).trim(), "Missing release notes");
  assert.ok(process.env.LOREWEAVE_UPDATER_PUBLIC_KEY?.trim(), "Missing updater public key");
}
console.log(`Verified Loreweave ${version}`);
