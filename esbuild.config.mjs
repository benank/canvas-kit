import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { execSync } from "node:child_process";
import { builtinModules as builtins } from "node:module";

const prod = process.argv[2] === "production";
const root = import.meta.dirname;

/** "1.0.0 · a1b2c3d · Dec 25, 10:40" — shown in settings, so it is easy to
 *  confirm which build a synced device is actually running. */
function buildStamp() {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  let sha = "nogit";
  try {
    sha = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim();
    if (execSync("git status --porcelain -- src styles.css manifest.json", { cwd: root }).toString().trim()) sha += "+";
  } catch {
    /* not a git checkout */
  }
  const when = new Date().toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  return `${version} · ${sha} · ${when}`;
}

/** The vault to copy into: $CANVAS_KIT_VAULT, or the first line of .vault-path
 *  (gitignored). Neither set = build only. */
function vaultPluginDir() {
  const file = path.join(root, ".vault-path");
  const vault =
    process.env.CANVAS_KIT_VAULT ||
    (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n")[0].trim() : "");
  if (!vault) return null;
  if (!fs.existsSync(path.join(vault, ".obsidian"))) {
    throw new Error(`Not an Obsidian vault (no .obsidian folder): ${vault}`);
  }
  return path.join(vault, ".obsidian", "plugins", "canvas-kit");
}

/** Copy via a temp file + rename, so a sync client never uploads half a file.
 *  Only build outputs are written; the plugin's own data.json is never touched. */
function copyToVault(stamp) {
  const dir = vaultPluginDir();
  if (!dir) {
    console.log("No vault configured (.vault-path) — skipped copying.");
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  const put = (name, data) => {
    const tmp = path.join(dir, `.${name}.tmp`);
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, path.join(dir, name));
  };
  for (const name of ["main.js", "manifest.json", "styles.css"]) put(name, fs.readFileSync(path.join(root, name)));
  put("build.json", JSON.stringify({ build: stamp }));
  console.log(`Copied to vault: ${stamp}`);
}

let stamp = buildStamp();
const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtins,
  ],
  format: "cjs",
  target: "es2021",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  plugins: [
    {
      name: "build-stamp-and-vault-copy",
      setup(build) {
        build.onStart(() => { stamp = buildStamp(); });
        build.onResolve({ filter: /^build-stamp$/ }, () => ({ path: "build-stamp", namespace: "stamp" }));
        build.onLoad({ filter: /.*/, namespace: "stamp" }, () => ({
          contents: `export const BUILD = ${JSON.stringify(stamp)};`,
        }));
        build.onEnd((result) => { if (!result.errors.length) copyToVault(stamp); });
      },
    },
  ],
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
