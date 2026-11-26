import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

const minimumWindowsNode = [24, 20, 0];

function versionOf(executable) {
  const result = spawnSync(executable, ["--version"], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0 || result.error) return undefined;
  const match = result.stdout.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1).map(Number) : undefined;
}

function atLeast(version, minimum) {
  for (let i = 0; i < minimum.length; i++) {
    if (version[i] !== minimum[i]) return version[i] > minimum[i];
  }
  return true;
}

const currentNode = process.execPath;
const currentVersion = versionOf(currentNode);
let node = currentNode;

const affectedWindowsNode = currentVersion?.[0] === 24 && !atLeast(currentVersion, minimumWindowsNode);
if (process.platform === "win32" && affectedWindowsNode) {
  const candidates = [...new Set([
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map(directory => join(directory, "node.exe")),
    join(process.env.USERPROFILE ?? "", ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "node", "bin", "node.exe")
  ])];
  node = candidates.find(candidate => existsSync(candidate) && atLeast(versionOf(candidate) ?? [], minimumWindowsNode));

  if (!node) {
    console.error(`Windows builds require Node.js ${minimumWindowsNode.join(".")} or later.`);
    console.error(`This process uses Node.js ${currentVersion.join(".")}; its Windows runtime can crash while Vite exits.`);
    process.exit(1);
  }
}

const selectedVersion = versionOf(node);
if (!selectedVersion) {
  console.error(`Could not read the Node.js version from ${node}`);
  process.exit(1);
}
if (node !== currentNode) {
  console.log(`Using Node.js ${selectedVersion.join(".")} for the Windows build (npm started under ${currentVersion.join(".")}).`);
}

const result = spawnSync(node, [resolve("node_modules/vite/bin/vite.js"), "build"], {
  cwd: process.cwd(),
  stdio: "inherit",
  windowsHide: true
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exitCode = result.status ?? 1;
