import fs from "node:fs/promises";

export async function loadEnvFile(envPath) {
  try {
    const raw = await fs.readFile(envPath, "utf8");
    const entries = {};

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }

      const idx = trimmed.indexOf("=");
      if (idx === -1) {
        continue;
      }

      const key = trimmed.slice(0, idx).trim();
      const value = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
      if (key && !(key in process.env)) {
        entries[key] = value;
      }
    }

    Object.assign(process.env, entries);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}
