import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { PDFDocument } from "pdf-lib";
import PptxGenJS from "pptxgenjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const OUTPUT_DIR = path.join(ROOT_DIR, "outputs");

const SLIDE = {
  width: 1280,
  height: 720,
};

const PPTX_SLIDE = {
  width: 13.333,
  height: 7.5,
};

const EXPORT_MODE = {
  imageOnly: "image_only",
  editableOverlay: "editable_overlay",
  experimentalEditableRebuild: "experimental_editable_rebuild",
};

export async function exportDeck(deck, options = {}) {
  const stamp = buildTimestamp();
  const safeTitle = sanitizeFilename(deck.title || "deck");
  const deckDir = path.join(OUTPUT_DIR, `${stamp}-${safeTitle}`);
  const fallbackDeckPath = path.join(deckDir, `${safeTitle}.pptx`);

  await fs.mkdir(deckDir, { recursive: true });

  const exportMode = normalizeExportMode(options.mode);
  await exportPptxPresentation(deck, fallbackDeckPath, exportMode);

  if (exportMode === EXPORT_MODE.experimentalEditableRebuild) {
    try {
      const rebuilt = await rebuildEditableDeckFromSlideImages({
        deck,
        deckDir,
        baseName: safeTitle,
        pythonCmd: cleanText(options.pythonCmd) || process.env.PDF2SLIDES_PYTHON || "python",
        defaultFont: cleanText(options.defaultFont) || process.env.PDF2SLIDES_DEFAULT_FONT || "Arial",
      });

      return {
        deckDir,
        deckPath: rebuilt.deckPath,
        webPath: toWebPath(rebuilt.deckPath),
        exportMode,
        warning: rebuilt.warning || "",
      };
    } catch (error) {
      return {
        deckDir,
        deckPath: fallbackDeckPath,
        webPath: toWebPath(fallbackDeckPath),
        exportMode: EXPORT_MODE.imageOnly,
        warning: `Experimental editable rebuild failed, returned image-only PPT instead. ${error.message}`,
      };
    }
  }

  return {
    deckDir,
    deckPath: fallbackDeckPath,
    webPath: toWebPath(fallbackDeckPath),
    exportMode,
  };
}

async function exportPptxPresentation(deck, deckPath, exportMode) {
  const presentation = new PptxGenJS();
  presentation.layout = "LAYOUT_WIDE";
  presentation.author = "Auto PPT Studio";
  presentation.company = "Auto PPT Studio";
  presentation.subject = "AI-generated presentation";
  presentation.title = cleanText(deck?.title) || "Auto PPT Deck";
  presentation.lang = "zh-CN";

  for (const [index, slideData] of deck.slides.entries()) {
    const slide = presentation.addSlide();
    applyBackground(slide, deck.palette);

    if (exportMode === EXPORT_MODE.editableOverlay) {
      await buildEditableOverlaySlide(slide, slideData, deck, index);
    } else {
      await buildImageOnlySlide(slide, slideData, deck);
    }

    if (slideData.speakerNotes?.length) {
      slide.addNotes(slideData.speakerNotes.join("\n"));
    }
  }

  await presentation.writeFile({ fileName: deckPath });
}

function applyBackground(slide, palette) {
  slide.background = {
    color: toHexColor(palette.background),
  };
}

async function buildImageOnlySlide(slide, slideData, deck) {
  await addVisual(slide, slideData, {
    left: 0,
    top: 0,
    width: SLIDE.width,
    height: SLIDE.height,
    fallbackFill: `${deck.palette.accent}22`,
  });
}

async function buildEditableOverlaySlide(slide, slideData, deck, index) {
  await addVisual(slide, slideData, {
    left: 0,
    top: 0,
    width: SLIDE.width,
    height: SLIDE.height,
    fallbackFill: `${deck.palette.accent}22`,
  });

  const textFrame = resolveTextFrame(slideData, index);

  slide.addShape("roundRect", {
    x: toPptxX(textFrame.left),
    y: toPptxY(textFrame.top),
    w: toPptxWidth(textFrame.width),
    h: toPptxHeight(textFrame.height),
    rectRadius: 0.08,
    fill: {
      color: toHexColor(deck.palette.background),
      transparency: index === 0 ? 25 : 20,
    },
    line: {
      color: toHexColor(deck.palette.text),
      pt: 0.75,
    },
  });

  slide.addText(slideData.title || `Slide ${index + 1}`, {
    x: toPptxX(textFrame.left + 28),
    y: toPptxY(textFrame.top + 26),
    w: toPptxWidth(textFrame.width - 56),
    h: toPptxHeight(index === 0 ? 150 : 96),
    margin: 0,
    bold: true,
    fontFace: "Poppins",
    fontSize: index === 0 ? 34 : 28,
    color: toHexColor(deck.palette.text),
    fit: "shrink",
    valign: "mid",
    breakLine: false,
    fill: {
      color: toHexColor(deck.palette.background),
      transparency: 100,
    },
    line: {
      color: toHexColor(deck.palette.background),
      pt: 0,
    },
  });

  slide.addText(slideData.subtitle || slideData.designIntent || "", {
    x: toPptxX(textFrame.left + 28),
    y: toPptxY(textFrame.top + (index === 0 ? 160 : 108)),
    w: toPptxWidth(textFrame.width - 56),
    h: toPptxHeight(84),
    margin: 0,
    fontFace: "Lato",
    fontSize: 16,
    color: toHexColor(deck.palette.muted),
    fit: "shrink",
    valign: "mid",
    fill: {
      color: toHexColor(deck.palette.background),
      transparency: 100,
    },
    line: {
      color: toHexColor(deck.palette.background),
      pt: 0,
    },
  });

  slide.addText(buildEditableBody(slideData), {
    x: toPptxX(textFrame.left + 28),
    y: toPptxY(textFrame.top + (index === 0 ? 266 : 214)),
    w: toPptxWidth(textFrame.width - 56),
    h: toPptxHeight(Math.max(120, textFrame.height - (index === 0 ? 336 : 284))),
    margin: 0,
    fontFace: "Lato",
    fontSize: index === 0 ? 19 : 20,
    color: toHexColor(deck.palette.text),
    breakLine: true,
    fit: "shrink",
    valign: "top",
    fill: {
      color: toHexColor(deck.palette.background),
      transparency: 100,
    },
    line: {
      color: toHexColor(deck.palette.background),
      pt: 0,
    },
  });
}

async function addVisual(slide, slideData, frame) {
  if (isRasterDataUrl(slideData.imageDataUrl)) {
    slide.addImage({
      data: normalizePptxDataUrl(slideData.imageDataUrl),
      x: toPptxX(frame.left),
      y: toPptxY(frame.top),
      w: toPptxWidth(frame.width),
      h: toPptxHeight(frame.height),
      altText: slideData.title,
    });
    return;
  }

  slide.addShape("rect", {
    x: toPptxX(frame.left),
    y: toPptxY(frame.top),
    w: toPptxWidth(frame.width),
    h: toPptxHeight(frame.height),
    fill: {
      color: toHexColor(frame.fallbackFill),
      transparency: 12,
    },
    line: {
      color: "FFFFFF",
      pt: 1,
    },
  });

  slide.addText(`${slideData.title}\n\nVisual pending`, {
    x: toPptxX(frame.left + 64),
    y: toPptxY(frame.top + 120),
    w: toPptxWidth(frame.width - 128),
    h: toPptxHeight(frame.height - 240),
    margin: 0,
    align: "center",
    valign: "mid",
    bold: true,
    color: "F7FAFF",
    fontFace: "Poppins",
    fontSize: 22,
    fit: "shrink",
  });
}

async function rebuildEditableDeckFromSlideImages({
  deck,
  deckDir,
  baseName,
  pythonCmd,
  defaultFont,
}) {
  const pdfPath = path.join(deckDir, `${baseName}-slides.pdf`);
  const rebuiltDeckPath = path.join(deckDir, `${baseName}-editable-rebuild.pptx`);

  await buildPdfFromSlideImages(deck, pdfPath);

  const script = [
    "from pdf2slides import Converter",
    "import sys",
    "src, dst, default_font = sys.argv[1:4]",
    "converter = Converter(enable_ocr=True, default_font=default_font, enforce_default_font=True)",
    "converter.convert(src, dst)",
  ].join("\n");

  await runProcess(pythonCmd, ["-c", script, pdfPath, rebuiltDeckPath, defaultFont], deckDir);

  return {
    deckPath: rebuiltDeckPath,
    warning:
      "Editable rebuild used pdf2slides OCR on generated slide images. Layout fidelity is experimental and depends on OCR quality.",
  };
}

async function buildPdfFromSlideImages(deck, outputPath) {
  const pdf = await PDFDocument.create();

  for (const slide of deck.slides) {
    if (!isPngOrJpegDataUrl(slide.imageDataUrl)) {
      throw new Error(
        "Experimental editable rebuild requires each slide to have a PNG or JPEG image first.",
      );
    }

    const parsed = parseImageDataUrl(slide.imageDataUrl);
    const page = pdf.addPage([SLIDE.width, SLIDE.height]);
    const embedded =
      parsed.mimeType === "image/png"
        ? await pdf.embedPng(parsed.bytes)
        : await pdf.embedJpg(parsed.bytes);

    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: SLIDE.width,
      height: SLIDE.height,
    });
  }

  const bytes = await pdf.save();
  await fs.writeFile(outputPath, bytes);
}

function resolveTextFrame(slideData, index) {
  const placement = String(slideData.textPlacement || "").toLowerCase();

  if (placement.includes("center") || placement.includes("中")) {
    return { left: 300, top: index === 0 ? 180 : 150, width: 680, height: index === 0 ? 360 : 400 };
  }
  if (placement.includes("bottom") || placement.includes("底")) {
    return { left: 84, top: 470, width: 1112, height: 180 };
  }
  if (placement.includes("top") || placement.includes("顶")) {
    return { left: 84, top: 70, width: 1112, height: 220 };
  }
  if (placement.includes("right") || placement.includes("右")) {
    return { left: 744, top: index === 0 ? 120 : 104, width: 430, height: index === 0 ? 500 : 520 };
  }
  if (placement.includes("left") || placement.includes("左")) {
    return { left: 84, top: index === 0 ? 120 : 104, width: 430, height: index === 0 ? 500 : 520 };
  }

  return index === 0
    ? { left: 84, top: 360, width: 520, height: 280 }
    : { left: 90, top: 112, width: 470, height: 500 };
}

function buildEditableBody(slideData) {
  const lines = [];

  if (slideData.designIntent) {
    lines.push(slideData.designIntent);
  }

  if (slideData.layoutLogic) {
    lines.push(slideData.layoutLogic);
  }

  for (const item of slideData.bullets || []) {
    lines.push(`• ${item}`);
  }

  return lines.slice(0, 6).join("\n");
}

function normalizeExportMode(value) {
  if (value === EXPORT_MODE.editableOverlay) {
    return value;
  }
  if (value === EXPORT_MODE.experimentalEditableRebuild) {
    return value;
  }
  return EXPORT_MODE.imageOnly;
}

function isRasterDataUrl(value) {
  return typeof value === "string" && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(value);
}

function isPngOrJpegDataUrl(value) {
  return typeof value === "string" && /^data:image\/(png|jpeg|jpg);base64,/i.test(value);
}

function normalizePptxDataUrl(value) {
  return String(value || "").replace(/^data:/i, "");
}

function parseImageDataUrl(value) {
  const match = String(value).match(/^data:(image\/(?:png|jpeg|jpg));base64,(.+)$/i);
  if (!match) {
    throw new Error("Unsupported image data format for editable rebuild");
  }

  return {
    mimeType: match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase(),
    bytes: Buffer.from(match[2], "base64"),
  };
}

async function runProcess(command, args, cwd) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stderr = "";
    let stdout = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `Process failed with exit code ${code}. ${cleanText(stderr) || cleanText(stdout) || "No details returned."}`,
        ),
      );
    });
  });
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toWebPath(filePath) {
  return `/${path.relative(ROOT_DIR, filePath).replace(/\\/g, "/")}`;
}

function sanitizeFilename(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "deck";
}

function buildTimestamp() {
  const date = new Date();
  const pad = (num) => String(num).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

function toPptxX(value) {
  return roundCoord((Number(value) / SLIDE.width) * PPTX_SLIDE.width);
}

function toPptxY(value) {
  return roundCoord((Number(value) / SLIDE.height) * PPTX_SLIDE.height);
}

function toPptxWidth(value) {
  return roundCoord((Number(value) / SLIDE.width) * PPTX_SLIDE.width);
}

function toPptxHeight(value) {
  return roundCoord((Number(value) / SLIDE.height) * PPTX_SLIDE.height);
}

function roundCoord(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function toHexColor(value) {
  return String(value || "")
    .replace(/^#/, "")
    .replace(/[^0-9a-f]/gi, "")
    .slice(0, 6) || "000000";
}
