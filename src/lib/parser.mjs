import path from "node:path";

import JSZip from "jszip";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export async function parseDocumentUpload({ filename, base64Data }) {
  if (!filename || !base64Data) {
    throw new Error("filename and base64Data are required");
  }

  const ext = path.extname(filename).toLowerCase();
  const buffer = Buffer.from(base64Data, "base64");

  if (!buffer.length) {
    throw new Error("Uploaded file is empty");
  }

  if ([".txt", ".md", ".markdown", ".text"].includes(ext)) {
    return {
      text: buffer.toString("utf8"),
      metadata: {
        fileType: ext.slice(1),
        filename,
      },
    };
  }

  if (ext === ".docx") {
    const text = await extractDocxText(buffer);
    return {
      text,
      metadata: {
        fileType: "docx",
        filename,
      },
    };
  }

  if (ext === ".pdf") {
    const result = await extractPdfText(buffer, filename);
    return {
      text: result.text,
      metadata: {
        fileType: "pdf",
        filename,
        pages: result.pages,
      },
    };
  }

  throw new Error(`Unsupported file type: ${ext || "unknown"}`);
}

async function extractDocxText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const preferredFiles = [
    "word/header1.xml",
    "word/document.xml",
    "word/footer1.xml",
    "word/footnotes.xml",
    "word/endnotes.xml",
  ];

  const availableFiles = preferredFiles.filter((name) => zip.file(name));
  if (!availableFiles.length) {
    throw new Error("No readable XML parts found in DOCX file");
  }

  const parts = [];

  for (const name of availableFiles) {
    const xml = await zip.file(name).async("string");
    const text = xmlToDocxText(xml);
    if (text) {
      parts.push(text);
    }
  }

  return parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

function xmlToDocxText(xml) {
  return decodeXmlEntities(
    xml
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<\/w:tr>/g, "\n")
      .replace(/<w:br\/>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .split("\n")
      .map((line) => line.trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
}

function decodeXmlEntities(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

async function extractPdfText(buffer, filename) {
  const task = getDocument({
    data: new Uint8Array(buffer),
    disableWorker: true,
    useSystemFonts: true,
    isEvalSupported: false,
  });

  try {
    const pdf = await task.promise;
    const pages = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const lines = [];
      let current = [];
      let lastY = null;

      for (const item of textContent.items) {
        if (!("str" in item)) {
          continue;
        }

        const value = String(item.str || "").trim();
        const y = Array.isArray(item.transform) ? item.transform[5] : null;
        const shouldBreak =
          current.length &&
          typeof y === "number" &&
          typeof lastY === "number" &&
          Math.abs(y - lastY) > 2;

        if (shouldBreak) {
          lines.push(current.join(" ").replace(/\s+/g, " ").trim());
          current = [];
        }

        if (value) {
          current.push(value);
        }

        lastY = typeof y === "number" ? y : lastY;

        if (item.hasEOL && current.length) {
          lines.push(current.join(" ").replace(/\s+/g, " ").trim());
          current = [];
        }
      }

      if (current.length) {
        lines.push(current.join(" ").replace(/\s+/g, " ").trim());
      }

      const pageText = lines.filter(Boolean).join("\n").trim();

      if (pageText) {
        pages.push(pageText);
      }
    }

    const text = pages.join("\n\n").trim();
    if (!text) {
      throw new Error("No extractable text found in PDF");
    }

    return {
      text,
      pages: pdf.numPages,
      filename,
    };
  } finally {
    await task.destroy();
  }
}
