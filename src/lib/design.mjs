import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const DESIGN_PATH = path.join(ROOT_DIR, "DESIGN.md");

export async function loadDesignContext(overrideMarkdown = "") {
  const inline = normalizeMarkdown(overrideMarkdown);
  if (inline) {
    return {
      loaded: true,
      path: "runtime:inline",
      markdown: inline,
      promptSnippet: buildPromptSnippet(inline),
      palette: extractPalette(inline),
      source: "runtime",
    };
  }

  try {
    const raw = await fs.readFile(DESIGN_PATH, "utf8");
    const normalized = normalizeMarkdown(raw);
    if (!normalized) {
      return emptyDesignContext();
    }

    return {
      loaded: true,
      path: DESIGN_PATH,
      markdown: normalized,
      promptSnippet: buildPromptSnippet(normalized),
      palette: extractPalette(normalized),
      source: "file",
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return emptyDesignContext();
    }
    throw error;
  }
}

function buildPromptSnippet(markdown) {
  const lines = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 80);

  return lines.join("\n");
}

function extractPalette(markdown) {
  const entries = {};
  const pattern = /`([^`]+)`:\s*`(#[0-9A-Fa-f]{6,8}|rgba?\([^)]+\))`/g;

  for (const match of markdown.matchAll(pattern)) {
    entries[match[1]] = match[2];
  }

  return entries;
}

function normalizeMarkdown(markdown) {
  return typeof markdown === "string" ? markdown.trim() : "";
}

function emptyDesignContext() {
  return {
    loaded: false,
    path: DESIGN_PATH,
    markdown: "",
    promptSnippet: "",
    palette: {},
    source: "none",
  };
}
