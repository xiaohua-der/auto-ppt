import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvFile } from "./lib/env.mjs";
import { readJson, sendError, sendJson, serveFile } from "./lib/http.mjs";
import { buildDeckPlan } from "./lib/planner.mjs";
import { generateSlideImage } from "./lib/images.mjs";
import { exportDeck } from "./lib/ppt.mjs";
import { parseDocumentUpload } from "./lib/parser.mjs";
import { loadDesignContext } from "./lib/design.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DEFAULT_TEXT_API_BASE_URL = "https://api.v3.cm/v1";
const DEFAULT_TEXT_API_MODEL = "qwen3.5-plus";
const DEFAULT_OPENAI_BASE_URL = "https://api.evolink.ai/v1";
const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2";
const DEFAULT_OPENAI_IMAGE_SIZE = "16:9";
const DEFAULT_OPENAI_IMAGE_RESOLUTION = "1K";
const DEFAULT_OPENAI_IMAGE_QUALITY = "medium";
const DEFAULT_OPENAI_IMAGE_COUNT = 1;
const IDLE_SHUTDOWN_DELAY_MS = Number(process.env.IDLE_SHUTDOWN_DELAY_MS || 5000);

await loadEnvFile(path.join(ROOT_DIR, ".env"));
await fs.mkdir(path.join(ROOT_DIR, "outputs"), { recursive: true });

const PORT = Number(process.env.PORT || 3000);
const MAX_PORT_ATTEMPTS = 20;
const clientSessions = new Map();
let idleShutdownTimer = null;
let isShuttingDown = false;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
      const designContext = await loadDesignContext();
      sendJson(res, 200, {
        ok: true,
        defaults: sanitizeRuntimeConfigForClient(buildRuntimeConfig({})),
        design: {
          loaded: designContext.loaded,
        },
        autoShutdown: buildAutoShutdownStatus(),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/client-session") {
      const payload = await readJson(req);
      const sessionId = normalizeSessionId(payload.sessionId);
      const action = normalizeSessionAction(payload.action);

      if (!sessionId) {
        sendError(res, 400, "sessionId is required");
        return;
      }

      if (action === "leave") {
        removeClientSession(sessionId);
      } else {
        touchClientSession(sessionId);
      }

      sendJson(res, 200, {
        ok: true,
        action,
        sessionId,
        autoShutdown: buildAutoShutdownStatus(),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/plan") {
      const payload = await readJson(req);
      const runtimeConfig = buildRuntimeConfig(payload.runtimeConfig || {});

      if (!String(payload.documentText || "").trim()) {
        sendError(res, 400, "documentText is required");
        return;
      }

      const plan = await buildDeckPlan({
        documentText: payload.documentText,
        audience: payload.audience,
        visualDirection: payload.visualDirection,
        targetSlideCount: payload.targetSlideCount,
        runtimeConfig,
      });

      const normalizedPlan = normalizePlanPrompts(plan);

      sendJson(res, 200, {
        ok: true,
        plan: normalizedPlan,
        runtimeConfigSummary: summarizeRuntimeConfig(runtimeConfig),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/parse-document") {
      const payload = await readJson(req);
      const result = await parseDocumentUpload({
        filename: payload.filename,
        base64Data: payload.base64Data,
      });

      sendJson(res, 200, {
        ok: true,
        ...result,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/generate-image") {
      const payload = await readJson(req);
      const runtimeConfig = buildRuntimeConfig(payload.runtimeConfig || {});
      const normalizedSlide = normalizeSlidePrompt(payload.slide);

      if (!normalizedSlide || !normalizedSlide.title) {
        sendError(res, 400, "slide is required");
        return;
      }

      const result = await generateSlideImage({
        slide: normalizedSlide,
        deckTitle: payload.deckTitle || "Presentation",
        visualDirection: payload.visualDirection || "",
        runtimeConfig,
        imageSize: payload.imageSize,
      });

      sendJson(res, 200, {
        ok: true,
        ...normalizeImageResultPrompts(result),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/export-ppt") {
      const payload = await readJson(req);
      const deck = normalizeDeck(payload.deck);

      if (!deck.slides.length) {
        sendError(res, 400, "deck.slides is required");
        return;
      }

      const result = await exportDeck(deck, payload.exportOptions || {});
      sendJson(res, 200, {
        ok: true,
        ...result,
      });
      return;
    }

    if (req.method === "GET" && pathname === "/") {
      await serveFile(res, path.join(PUBLIC_DIR, "index.html"));
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/public/")) {
      await serveFile(res, path.join(ROOT_DIR, pathname));
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/outputs/")) {
      await serveFile(res, path.join(ROOT_DIR, pathname));
      return;
    }

    sendError(res, 404, "Route not found");
  } catch (error) {
    console.error("[server] Unhandled request error.", error);
    sendError(res, 500, error.message);
  }
});

startServer(PORT);

function buildAutoShutdownStatus() {
  return {
    enabled: true,
    activeClients: clientSessions.size,
    mode: "page_close_only",
    shutdownDelayMs: IDLE_SHUTDOWN_DELAY_MS,
    shutdownScheduled: Boolean(idleShutdownTimer),
  };
}

function normalizeSessionId(value) {
  const normalized = String(value || "").trim();
  return /^[a-zA-Z0-9._:-]{8,120}$/.test(normalized) ? normalized : "";
}

function normalizeSessionAction(value) {
  return value === "leave" ? "leave" : "heartbeat";
}

function touchClientSession(sessionId) {
  clientSessions.set(sessionId, Date.now());
  cancelIdleShutdown();
}

function removeClientSession(sessionId) {
  clientSessions.delete(sessionId);
  scheduleIdleShutdownIfNeeded("page-closed");
}

function scheduleIdleShutdownIfNeeded(reason) {
  if (isShuttingDown) {
    return;
  }

  if (clientSessions.size > 0 || idleShutdownTimer) {
    return;
  }

  scheduleIdleShutdownTimer(reason);
}

function scheduleIdleShutdownTimer(reason) {
  if (idleShutdownTimer) {
    return;
  }

  idleShutdownTimer = setTimeout(() => {
    shutdownServerIfIdle(reason);
  }, IDLE_SHUTDOWN_DELAY_MS);
  idleShutdownTimer.unref?.();
}

function cancelIdleShutdown() {
  if (!idleShutdownTimer) {
    return;
  }

  clearTimeout(idleShutdownTimer);
  idleShutdownTimer = null;
}

function shutdownServerIfIdle(reason) {
  idleShutdownTimer = null;

  if (clientSessions.size > 0 || isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  console.log(`[server] No active browser sessions remain (${reason}). Releasing port.`);

  server.close((error) => {
    if (error) {
      console.error("[server] Failed to close cleanly.", error);
      process.exit(1);
      return;
    }
    process.exit(0);
  });

  const forceExitTimer = setTimeout(() => {
    process.exit(0);
  }, 2000);
  forceExitTimer.unref?.();
}

function buildRuntimeConfig(input) {
  return {
    textApi: {
      baseUrl:
        input?.textApi?.baseUrl ||
        input?.qwen?.baseUrl ||
        process.env.TEXT_API_BASE_URL ||
        process.env.QWEN_API_BASE_URL ||
        DEFAULT_TEXT_API_BASE_URL,
      apiKey: input?.textApi?.apiKey || input?.qwen?.apiKey || process.env.TEXT_API_KEY || process.env.QWEN_API_KEY || "",
      model:
        input?.textApi?.model ||
        input?.qwen?.model ||
        process.env.TEXT_API_MODEL ||
        process.env.QWEN_MODEL ||
        DEFAULT_TEXT_API_MODEL,
    },
    openai: {
      baseUrl: input?.openai?.baseUrl || process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL,
      apiKey: input?.openai?.apiKey || process.env.OPENAI_API_KEY || "",
      model: input?.openai?.model || process.env.OPENAI_IMAGE_MODEL || DEFAULT_OPENAI_IMAGE_MODEL,
      imageSize: input?.openai?.imageSize || process.env.OPENAI_IMAGE_SIZE || DEFAULT_OPENAI_IMAGE_SIZE,
      imageResolution:
        input?.openai?.imageResolution || process.env.OPENAI_IMAGE_RESOLUTION || DEFAULT_OPENAI_IMAGE_RESOLUTION,
      imageQuality: input?.openai?.imageQuality || process.env.OPENAI_IMAGE_QUALITY || DEFAULT_OPENAI_IMAGE_QUALITY,
      imageCount: Number(input?.openai?.imageCount || process.env.OPENAI_IMAGE_COUNT || DEFAULT_OPENAI_IMAGE_COUNT),
    },
    design: {
      markdown: typeof input?.design?.markdown === "string" ? input.design.markdown : "",
    },
  };
}

function sanitizeRuntimeConfigForClient(runtimeConfig) {
  return {
    ...runtimeConfig,
    textApi: {
      ...runtimeConfig.textApi,
      apiKey: "",
    },
    openai: {
      ...runtimeConfig.openai,
      apiKey: "",
    },
  };
}

function summarizeRuntimeConfig(runtimeConfig) {
  return {
    textApiConfigured: Boolean(runtimeConfig.textApi.apiKey && runtimeConfig.textApi.model),
    openaiConfigured: Boolean(runtimeConfig.openai.apiKey && runtimeConfig.openai.model),
    textApiBaseUrl: runtimeConfig.textApi.baseUrl,
    textApiModel: runtimeConfig.textApi.model,
    openaiBaseUrl: runtimeConfig.openai.baseUrl,
    openaiModel: runtimeConfig.openai.model,
    openaiImageSize: runtimeConfig.openai.imageSize,
    openaiImageResolution: runtimeConfig.openai.imageResolution,
    openaiImageQuality: runtimeConfig.openai.imageQuality,
    designOverride: Boolean(runtimeConfig.design.markdown.trim()),
  };
}

function normalizeDeck(deck) {
  return {
    title: String(deck?.title || "Auto PPT Deck").trim(),
    subtitle: String(deck?.subtitle || "").trim(),
    visualDirection: String(deck?.visualDirection || "").trim(),
    palette: {
      background: deck?.palette?.background || "#07111F",
      surface: deck?.palette?.surface || "#101B32",
      accent: deck?.palette?.accent || "#4CC9F0",
      accentSoft: deck?.palette?.accentSoft || "#9FE7D7",
      text: deck?.palette?.text || "#F7FAFF",
      muted: deck?.palette?.muted || "#A6B3CE",
    },
    slides: Array.isArray(deck?.slides)
      ? deck.slides.map((slide, index) => ({
          id: slide.id || `slide-${index + 1}`,
          title: String(slide.title || `Slide ${index + 1}`).trim(),
          subtitle: String(slide.subtitle || "").trim(),
          bullets: Array.isArray(slide.bullets)
            ? slide.bullets.map((item) => String(item).trim()).filter(Boolean).slice(0, 5)
            : [],
          speakerNotes: Array.isArray(slide.speakerNotes)
            ? slide.speakerNotes.map((item) => String(item).trim()).filter(Boolean).slice(0, 5)
            : [],
          narrativeRole: String(slide.narrativeRole || (index === 0 ? "cover" : "content")).trim(),
          designIntent: String(slide.designIntent || "").trim(),
          layoutLogic: String(slide.layoutLogic || "").trim(),
          textPlacement: String(slide.textPlacement || (index === 0 ? "left lower third" : "left side")).trim(),
          imagePrompt: normalizePromptRatios(slide.imagePrompt),
          imageDataUrl: typeof slide.imageDataUrl === "string" ? slide.imageDataUrl : null,
          referenceImageDataUrl: typeof slide.referenceImageDataUrl === "string" ? slide.referenceImageDataUrl : null,
          referenceImageRemoteUrl: typeof slide.referenceImageRemoteUrl === "string" ? slide.referenceImageRemoteUrl : "",
          referenceImageName: typeof slide.referenceImageName === "string" ? slide.referenceImageName : "",
        }))
      : [],
  };
}

function normalizePlanPrompts(plan) {
  return {
    ...plan,
    slides: Array.isArray(plan?.slides)
      ? plan.slides.map((slide) => normalizeSlidePrompt(slide))
      : [],
  };
}

function normalizeSlidePrompt(slide) {
  return {
    ...slide,
    imagePrompt: normalizePromptRatios(slide?.imagePrompt),
  };
}

function normalizeImageResultPrompts(result) {
  return {
    ...result,
    finalPrompt: normalizePromptRatios(result?.finalPrompt),
  };
}

function normalizePromptRatios(value) {
  return String(value || "")
    .replace(/\b9:16\b/g, "16:9")
    .replace(/width-to-height ratio 9:16/gi, "width-to-height ratio 16:9")
    .replace(/底边（宽）:高\s*=\s*9:16/g, "底边（宽）:高 = 16:9");
}

function startServer(initialPort) {
  let currentPort = initialPort;

  const tryListen = () => {
    server.once("error", handleListenError);
    server.listen(currentPort, () => {
      server.off("error", handleListenError);
      console.log(`Auto PPT Studio running at http://localhost:${currentPort}`);
    });
  };

  const handleListenError = (error) => {
    if (error?.code !== "EADDRINUSE") {
      throw error;
    }

    server.off("error", handleListenError);

    if (currentPort >= initialPort + MAX_PORT_ATTEMPTS - 1) {
      throw new Error(`No available port found between ${initialPort} and ${currentPort}`);
    }

    currentPort += 1;
    console.log(`Port ${currentPort - 1} is in use, retrying on http://localhost:${currentPort}`);
    setTimeout(tryListen, 100);
  };

  tryListen();
}
