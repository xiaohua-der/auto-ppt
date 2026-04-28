import { loadDesignContext } from "./design.mjs";

const DEFAULT_EVO_POLL_INTERVAL_MS = 3000;
const DEFAULT_EVO_TIMEOUT_MS = 180000;
const FIXED_PPT_IMAGE_RATIO = "16:9";
const EVOLINK_FILE_API_BASE_URL = "https://files-api.evolink.ai/api/v1/files/upload";

export async function generateSlideImage({
  slide,
  deckTitle,
  visualDirection,
  runtimeConfig,
  imageSize,
}) {
  const designContext = await loadDesignContext(runtimeConfig?.design?.markdown);
  const finalPrompt = buildFinalPrompt({
    slide,
    deckTitle,
    visualDirection,
    designLoaded: designContext.loaded,
  });

  if (runtimeConfig?.openai?.apiKey && runtimeConfig?.openai?.model) {
    try {
      const image = await callImageApi({
        baseUrl: runtimeConfig.openai.baseUrl,
        apiKey: runtimeConfig.openai.apiKey,
        model: runtimeConfig.openai.model,
        prompt: finalPrompt,
        size: FIXED_PPT_IMAGE_RATIO,
        resolution: runtimeConfig.openai.imageResolution || "1K",
        quality: runtimeConfig.openai.imageQuality || "medium",
        count: runtimeConfig.openai.imageCount || 1,
        referenceImageDataUrl: slide.referenceImageDataUrl,
        referenceImageRemoteUrl: slide.referenceImageRemoteUrl,
        referenceImageName: slide.referenceImageName,
      });

      return {
        imageDataUrl: image.imageDataUrl,
        finalPrompt,
        source: image.source,
        providerDetails: image.providerDetails,
        referenceImageUrl: image.referenceImageUrl || null,
      };
    } catch (error) {
      return {
        imageDataUrl: placeholderDataUrl(slide.title, slide.subtitle),
        finalPrompt,
        source: "placeholder",
        warning: `Image generation failed, using placeholder. ${error.message}`,
      };
    }
  }

  return {
    imageDataUrl: placeholderDataUrl(slide.title, slide.subtitle),
    finalPrompt,
    source: "placeholder",
    warning: "No OpenAI image credentials supplied, using placeholder preview.",
  };
}

function buildFinalPrompt({ slide, deckTitle, visualDirection, designLoaded }) {
  return [
    slide.imagePrompt,
    `整套演示稿标题：${deckTitle}。`,
    visualDirection ? `整体视觉方向：${visualDirection}。` : "",
    "请生成一张完整的 PPT 页面图，而不是普通海报。",
    "这张图必须是横版宽屏页面，底边（宽）:高 = 16:9。",
    "请严格按标准宽屏演示文稿页面来构图，适合电脑屏幕和投影展示。",
    "必须输出无白边、无留边、整页铺满的 16:9 PPT 页面，不要在画面左右或上下留下白色边框。",
    "不要生成方图，不要生成竖版封面，不要做成海报比例。",
    "16:9 widescreen presentation slide, landscape, width-to-height ratio 16:9, full-slide layout, edge-to-edge, full bleed, no white borders, no margins, not square, not poster.",
    slide.title ? `请在页面中准确渲染标题：${slide.title}。` : "",
    slide.subtitle ? `请在页面中渲染副标题或补充说明：${slide.subtitle}。` : "",
    Array.isArray(slide.bullets) && slide.bullets.length
      ? `请把这些要点直接作为页面文字组织出来：${slide.bullets.join("；")}。`
      : "",
    slide.narrativeRole ? `这一页的叙事角色：${slide.narrativeRole}。` : "",
    slide.designIntent ? `设计意图：${slide.designIntent}。` : "",
    slide.layoutLogic ? `排版逻辑：${slide.layoutLogic}。` : "",
    slide.textPlacement ? `主要文字区域放在：${slide.textPlacement}。` : "",
    slide.referenceImageDataUrl || slide.referenceImageRemoteUrl
      ? "如果提供了参考图，请继承参考图中的主体构图、对象关系、风格线索或材质特征，再结合本页文字生成完整演示页面。"
      : "",
    designLoaded ? "请遵循项目默认设计系统的配色、密度、字体气质和组件氛围。" : "",
    "这应该是一张已经完成设计的整页演示视觉，不是无文字背景图。",
  ]
    .filter(Boolean)
    .join(" ");
}

async function callImageApi({
  baseUrl,
  apiKey,
  model,
  prompt,
  size,
  resolution,
  quality,
  count,
  referenceImageDataUrl,
  referenceImageRemoteUrl,
  referenceImageName,
}) {
  const url = `${baseUrl.replace(/\/$/, "")}/images/generations`;
  const resolvedReferenceImageUrl = await resolveReferenceImageUrl({
    baseUrl,
    apiKey,
    referenceImageDataUrl,
    referenceImageRemoteUrl,
    referenceImageName,
  });
  const payloadVariants = buildPayloadVariants({
    model,
    prompt,
    size,
    resolution,
    quality,
    count,
    referenceImageUrl: resolvedReferenceImageUrl,
  });

  let lastError = null;
  for (const payload of payloadVariants) {
    try {
      const initial = await postImageWithRetry(url, apiKey, payload);

      const directImage = await extractImageFromResponse(initial);
      if (directImage) {
        return {
          ...directImage,
          source: "openai",
          referenceImageUrl: resolvedReferenceImageUrl || null,
        };
      }

      if (looksLikeAsyncTask(initial)) {
        const completedTask = await waitForTaskCompletion({
          baseUrl,
          apiKey,
          taskId: initial.id,
        });
        const taskImage = await extractImageFromResponse(completedTask);
        if (taskImage) {
          return {
            ...taskImage,
            source: "openai-async",
            referenceImageUrl: resolvedReferenceImageUrl || null,
          };
        }

        lastError = new Error(
          `Async task completed but no image result found: ${JSON.stringify(summarizeImageResponse(completedTask))}`,
        );
        continue;
      }

      lastError = new Error(
        `No compatible image field found in response: ${JSON.stringify(summarizeImageResponse(initial))}`,
      );
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("No image bytes returned");
}

function buildPayloadVariants({ model, prompt, size, resolution, quality, count, referenceImageUrl }) {
  const normalizedCount = clampCount(count);
  const common = {
    model,
    prompt,
    quality: quality || "medium",
    n: normalizedCount,
    ...(referenceImageUrl ? { image_urls: [referenceImageUrl] } : {}),
  };

  const variants = [];
  const normalizedSize = typeof size === "string" ? size.trim() : "";
  const isRatioSize = /^\d+:\d+$/.test(normalizedSize);

  if (isRatioSize) {
    variants.push({
      ...common,
      size: normalizedSize,
      resolution: resolution || "1K",
    });
  }

  variants.push({
    ...common,
    size: normalizedSize || "16:9",
    output_format: "png",
  });

  variants.push({
    ...common,
    size: normalizedSize || "16:9",
  });

  variants.push({
    ...common,
    image_size: normalizedSize || "16:9",
  });

  return dedupePayloads(variants);
}

function dedupePayloads(payloads) {
  const seen = new Set();
  return payloads.filter((payload) => {
    const key = JSON.stringify(payload);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

async function resolveReferenceImageUrl({
  baseUrl,
  apiKey,
  referenceImageDataUrl,
  referenceImageRemoteUrl,
  referenceImageName,
}) {
  if (isHttpUrl(referenceImageDataUrl)) {
    return referenceImageDataUrl;
  }

  if (referenceImageDataUrl) {
    if (!isEvoLinkBaseUrl(baseUrl)) {
      throw new Error("Reference image generation currently supports EvoLink image routes only.");
    }

    return uploadReferenceImageToEvoLink({
      apiKey,
      imageDataUrl: referenceImageDataUrl,
      fileName: referenceImageName,
    });
  }

  if (referenceImageRemoteUrl) {
    return referenceImageRemoteUrl;
  }

  return null;
}

async function uploadReferenceImageToEvoLink({ apiKey, imageDataUrl, fileName }) {
  const response = await fetch(`${EVOLINK_FILE_API_BASE_URL}/base64`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      base64_data: imageDataUrl,
      file_name: sanitizeUploadFileName(fileName, imageDataUrl),
    }),
  });

  const raw = await response.text();
  const json = raw ? JSON.parse(raw) : {};

  if (!response.ok || json.success === false || !json?.data?.file_url) {
    throw new Error(
      `EvoLink file upload failed${response.status ? ` (${response.status})` : ""}: ${json?.msg || raw || "Unknown error"}`,
    );
  }

  return String(json.data.file_url);
}

function sanitizeUploadFileName(fileName, imageDataUrl) {
  const ext = inferExtensionFromDataUrl(imageDataUrl);
  const cleanBase = String(fileName || "reference-image")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "reference-image";

  return `${cleanBase}.${ext}`;
}

function inferExtensionFromDataUrl(imageDataUrl) {
  const match = String(imageDataUrl || "").match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i);
  if (!match) {
    return "png";
  }
  return match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
}

function isEvoLinkBaseUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return /(^|\.)evolink\.ai$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function isHttpUrl(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

function clampCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return 1;
  }
  return Math.max(1, Math.min(10, Math.round(num)));
}

function looksLikeAsyncTask(json) {
  return Boolean(
    json &&
      typeof json === "object" &&
      typeof json.id === "string" &&
      typeof json.status === "string" &&
      ["pending", "processing", "completed", "failed", "queued", "running"].includes(json.status),
  );
}

async function waitForTaskCompletion({ baseUrl, apiKey, taskId }) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < DEFAULT_EVO_TIMEOUT_MS) {
    const task = await fetchTaskStatus({ baseUrl, apiKey, taskId });
    const status = String(task.status || "").toLowerCase();

    if (["completed", "succeeded", "success"].includes(status)) {
      return task;
    }

    if (["failed", "error", "cancelled", "canceled"].includes(status)) {
      const error = task.error || task.last_error || {};
      const code = error.code ? ` [${error.code}]` : "";
      const message = error.message || task.message || "Unknown task failure";
      throw new Error(`Image task failed${code}: ${message}`);
    }

    await sleep(DEFAULT_EVO_POLL_INTERVAL_MS);
  }

  throw new Error(`Image task timed out after ${Math.round(DEFAULT_EVO_TIMEOUT_MS / 1000)}s`);
}

async function fetchTaskStatus({ baseUrl, apiKey, taskId }) {
  const url = `${baseUrl.replace(/\/$/, "")}/tasks/${encodeURIComponent(taskId)}`;
  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${apiKey}`,
    },
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Task status API ${response.status}: ${text}`);
  }

  return response.json();
}

async function extractImageFromResponse(json) {
  const candidates = collectImageCandidates(json);

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    if (typeof candidate === "string") {
      const normalized = normalizeImageString(candidate);
      if (normalized) {
        return {
          imageDataUrl: /^https?:\/\//i.test(normalized) ? await fetchImageAsDataUrl(normalized) : normalized,
          providerDetails: detectProviderDetails(normalized),
        };
      }
      continue;
    }

    if (typeof candidate === "object") {
      const nested = [
        candidate.b64_json,
        candidate.base64,
        candidate.image_base64,
        candidate.imageBase64,
        candidate.data,
        candidate.url,
        candidate.image_url,
        candidate.imageUrl,
      ];

      for (const entry of nested) {
        const normalized = await normalizeCandidateEntry(entry);
        if (normalized) {
          return {
            imageDataUrl: normalized,
            providerDetails: detectProviderDetails(normalized),
          };
        }
      }
    }
  }

  return null;
}

function collectImageCandidates(json) {
  const output = [];
  const roots = [
    json?.data,
    json?.output,
    json?.images,
    json?.result,
    json?.results,
    json?.image,
    json?.task_result,
    json?.taskResult,
  ];

  for (const root of roots) {
    if (Array.isArray(root)) {
      output.push(...root);
    } else if (root) {
      output.push(root);
    }
  }

  output.push(
    json?.b64_json,
    json?.image_base64,
    json?.imageUrl,
    json?.url,
    json?.result_url,
    json?.resultUrl,
  );
  return output.filter(Boolean);
}

async function normalizeCandidateEntry(entry) {
  if (!entry) {
    return null;
  }

  if (typeof entry === "object") {
    const possible =
      entry.url ||
      entry.b64_json ||
      entry.base64 ||
      entry.data ||
      entry.image_url ||
      entry.imageUrl ||
      entry.image_base64;
    return normalizeCandidateEntry(possible);
  }

  const normalized = normalizeImageString(entry);
  if (!normalized) {
    return null;
  }

  if (/^https?:\/\//i.test(normalized)) {
    return fetchImageAsDataUrl(normalized);
  }

  return normalized;
}

function normalizeImageString(value) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith("data:image/")) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (looksLikeBase64(trimmed)) {
    const mime = detectMimeType(trimmed);
    return `data:${mime};base64,${trimmed}`;
  }

  return null;
}

function looksLikeBase64(value) {
  return /^[A-Za-z0-9+/=\r\n_-]+$/.test(value) && value.length > 128;
}

function detectMimeType(b64) {
  const normalized = b64.replace(/\s+/g, "");
  if (normalized.startsWith("/9j/")) {
    return "image/jpeg";
  }
  if (normalized.startsWith("UklGR")) {
    return "image/webp";
  }
  if (normalized.startsWith("R0lGOD")) {
    return "image/gif";
  }
  return "image/png";
}

function detectProviderDetails(value) {
  if (value.startsWith("data:image/")) {
    return "inline-image";
  }
  if (/^https?:\/\//i.test(value)) {
    return "remote-image-url";
  }
  return "unknown-image-format";
}

async function fetchImageAsDataUrl(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch generated image URL ${response.status}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") || "image/png";
  const b64 = Buffer.from(arrayBuffer).toString("base64");
  return `data:${contentType};base64,${b64}`;
}

async function postImageWithRetry(url, apiKey, payload) {
  const maxAttempts = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await postImage(url, apiKey, payload);
    } catch (error) {
      lastError = error;
      if (!isRetryableImageError(error) || attempt === maxAttempts) {
        throw error;
      }
      await sleep(1200 * attempt);
    }
  }

  throw lastError;
}

function isRetryableImageError(error) {
  const message = String(error?.message || "");
  return (
    message.includes("429") ||
    message.includes("RateLimitReached") ||
    message.includes("temporarily unavailable") ||
    message.includes("timeout") ||
    message.includes("resource_exhausted") ||
    message.includes("generation_timeout") ||
    message.includes("负载已饱和")
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeImageResponse(json) {
  return {
    keys: json && typeof json === "object" ? Object.keys(json).slice(0, 12) : [],
    firstDataKeys:
      Array.isArray(json?.data) && json.data[0] && typeof json.data[0] === "object"
        ? Object.keys(json.data[0]).slice(0, 12)
        : [],
    firstOutputKeys:
      Array.isArray(json?.output) && json.output[0] && typeof json.output[0] === "object"
        ? Object.keys(json.output[0]).slice(0, 12)
        : [],
    status: json?.status || "",
    taskId: json?.id || "",
  };
}

function placeholderDataUrl(title, subtitle) {
  const lines = [title, subtitle].filter(Boolean).slice(0, 2);
  const label = escapeXml(lines.join(" | ") || "Image Preview");
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900">
      <defs>
        <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#0b132b" />
          <stop offset="50%" stop-color="#1c2541" />
          <stop offset="100%" stop-color="#3a506b" />
        </linearGradient>
      </defs>
      <rect width="1600" height="900" fill="url(#bg)" />
      <circle cx="1260" cy="220" r="220" fill="rgba(92,225,230,0.18)" />
      <circle cx="220" cy="760" r="220" fill="rgba(255,255,255,0.08)" />
      <rect x="96" y="90" width="1408" height="720" rx="40" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.15)" />
      <text x="150" y="675" font-family="Segoe UI, Arial, sans-serif" font-size="52" fill="#F7FAFF">${label}</text>
      <text x="150" y="745" font-family="Segoe UI, Arial, sans-serif" font-size="26" fill="#A6B3CE">Placeholder preview. Add image API credentials to generate final visuals.</text>
    </svg>
  `.trim();

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function postImage(url, apiKey, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`OpenAI Images API ${response.status}: ${text}`);
  }

  return response.json();
}
