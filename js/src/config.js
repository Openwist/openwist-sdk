/** Where the CLI keeps the key you saved with `openwist login` (Node only). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function configDir() {
  const env = process.env.OPENWIST_CONFIG_DIR;
  if (env) return env;
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "openwist");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "openwist");
}

export const configPath = () => path.join(configDir(), "config.json");

export function readConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

export function writeConfig(data) {
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  const fd = fs.openSync(tmp, "w", 0o600);      // the key is readable by you only
  try { fs.writeSync(fd, JSON.stringify(data, null, 1)); } finally { fs.closeSync(fd); }
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, p);
  return p;
}

export const mask = (key) => (!key ? "not set" : key.length > 8 ? "…" + key.slice(-4) : "set");
