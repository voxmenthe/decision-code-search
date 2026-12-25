import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProviderId } from "../judge.ts";

const keyNames: Record<ProviderId, string> = {
  typesafe: "TYPESAFE_API_KEY",
  gemini: "GEMINI_API_KEY",
  openai: "OPENAI_API_KEY",
  nace: "NACE_API_KEY",
};

export function parseEnvFile(text: string): Record<string, string> {
  const entries: Record<string, string> = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    const match = /^(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/.exec(line.trim());
    if (!match) continue;
    const [, name, rest] = match;
    const value = rest!.trimStart();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quoted = /^(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(value);
      if (!quoted) throw new Error("Invalid quoted environment value");
      entries[name!] = quoted[1] ?? quoted[2]!;
    } else {
      entries[name!] = rest!.replace(/\s+#.*$/, "").trim();
    }
  }
  return entries;
}

export function resolveApiKey(
  provider: ProviderId,
  opts: { env?: NodeJS.ProcessEnv; envFilePath?: string } = {},
): string {
  const name = keyNames[provider];
  const fromEnv = (opts.env ?? process.env)[name]?.trim();
  if (fromEnv) return fromEnv;

  let text: string;
  try {
    text = fs.readFileSync(opts.envFilePath ?? path.join(os.homedir(), ".env"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("Could not read environment file for " + name);
    }
    throw new Error("Missing environment file and unset " + name);
  }
  const key = parseEnvFile(text)[name]?.trim();
  if (!key) throw new Error("Missing or empty " + name);
  return key;
}
