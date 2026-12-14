import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function copyDict(pkg: string, destName: string) {
  const pkgDir = dirname(require.resolve(`${pkg}/package.json`));
  const dest = join(root, "public", "dicts", destName);
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(pkgDir, "index.aff"), join(dest, "index.aff"));
  copyFileSync(join(pkgDir, "index.dic"), join(dest, "index.dic"));
}

copyDict("dictionary-en", "en");
copyDict("dictionary-fr", "fr");
console.log("Copied spellcheck dictionaries to public/dicts/");
