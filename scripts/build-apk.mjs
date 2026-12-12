// Build APK debug lewat Gradle wrapper, lalu salin ke dist/.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const android = join(root, "android");
const env = { ...process.env };
const studioJbr = "C:\\Program Files\\Android\\Android Studio\\jbr";
if (!env.JAVA_HOME && process.platform === "win32" && existsSync(studioJbr)) env.JAVA_HOME = studioJbr;
const gradlew = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
execFileSync(gradlew, ["assembleDebug", "--no-daemon"], { cwd: android, env, stdio: "inherit", shell: process.platform === "win32" });
const apk = join(android, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
mkdirSync(join(root, "dist"), { recursive: true });
cpSync(apk, join(root, "dist", "RuangMuse-debug.apk"));
console.log("APK: dist/RuangMuse-debug.apk");
