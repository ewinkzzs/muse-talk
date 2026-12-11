// Salin file web statis ke www/ untuk dibungkus Capacitor.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "www");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const file of ["index.html", "app.js", "features.js", "media.js", "social.js", "styles.css"]) {
  cpSync(join(root, file), join(out, file));
}
console.log("www/ siap");
