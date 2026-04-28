const STORAGE_KEY = "auto-ppt-studio-state-v1";
const CLIENT_SESSION_KEY = "auto-ppt-studio-client-session-id";
const CLIENT_HEARTBEAT_INTERVAL_MS = 15000;
const storage = window.sessionStorage;

const state = {
  deck: null,
  runtimeDefaults: null,
};
let clientSessionId = "";
let clientHeartbeatTimer = 0;
let clientSessionClosed = false;

const demoDoc = `# Auto PPT Studio

## Background
Teams often have long documents but still need a polished presentation quickly. The first slide matters because it sets the visual language for the full deck.

## Problem
Traditional deck creation is slow. Slides often inherit rigid templates instead of being designed around the actual message and pacing of each page.

## Solution
The system should extract text first, let the text API identify the chapters, then ask the text API to return not only content but also the design intent, layout logic, text placement, and image direction for each slide.

## Workflow
Users upload a document, review the chapter-aware outline, refine the cover design, regenerate page visuals, and export an editable PPT.

## Value
This keeps the text editable, avoids screenshot-like decks, and lets the image model do the heavy visual lifting without being trapped in a static slide template.
`;

const els = {
  audience: document.querySelector("#audience"),
  deckMeta: document.querySelector("#deck-meta"),
  documentFile: document.querySelector("#document-file"),
  documentText: document.querySelector("#document-text"),
  downloadBox: document.querySelector("#download-box"),
  exportButton: document.querySelector("#export-button"),
  exportMode: document.querySelector("#export-mode"),
  fillDemo: document.querySelector("#fill-demo"),
  generateAllImages: document.querySelector("#generate-all-images"),
  healthButton: document.querySelector("#health-button"),
  imageSize: document.querySelector("#image-size"),
  openaiApiKey: document.querySelector("#openai-api-key"),
  openaiBaseUrl: document.querySelector("#openai-base-url"),
  openaiModel: document.querySelector("#openai-model"),
  planButton: document.querySelector("#plan-button"),
  textApiKey: document.querySelector("#text-api-key"),
  textApiBaseUrl: document.querySelector("#text-api-base-url"),
  textApiModel: document.querySelector("#text-api-model"),
  slideTemplate: document.querySelector("#slide-card-template"),
  slidesRoot: document.querySelector("#slides-root"),
  statusBox: document.querySelector("#status-box"),
  syncCoverStyle: document.querySelector("#sync-cover-style"),
  targetSlides: document.querySelector("#target-slides"),
  visualDirection: document.querySelector("#visual-direction"),
};

hydrateFromStorage();
bindEvents();
initializeClientSession();
loadDefaults();

function bindEvents() {
  els.fillDemo.addEventListener("click", () => {
    els.documentText.value = demoDoc;
    saveAppState();
    setStatus("已填入示例文档。");
  });

  els.documentFile.addEventListener("change", handleLocalFile);
  els.healthButton.addEventListener("click", () => loadDefaults(true));
  els.planButton.addEventListener("click", handlePlan);
  els.generateAllImages.addEventListener("click", handleGenerateAllImages);
  els.exportButton.addEventListener("click", handleExport);
  els.syncCoverStyle.addEventListener("click", syncCoverStyleToSlides);
  els.visualDirection.addEventListener("input", handleVisualDirectionInput);

  for (const element of topLevelPersistedInputs()) {
    element.addEventListener("input", saveAppState);
    element.addEventListener("change", saveAppState);
  }
}

function initializeClientSession() {
  clientSessionId = getOrCreateClientSessionId();
  startClientHeartbeat();

  window.addEventListener("pagehide", handleClientSessionPageHide, { capture: true });
  window.addEventListener("beforeunload", handleClientSessionPageHide, { capture: true });
  window.addEventListener("pageshow", handleClientSessionPageShow);
}

function getOrCreateClientSessionId() {
  const existing = storage.getItem(CLIENT_SESSION_KEY);
  if (existing) {
    return existing;
  }

  const created = window.crypto?.randomUUID
    ? `client-${window.crypto.randomUUID()}`
    : `client-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  storage.setItem(CLIENT_SESSION_KEY, created);
  return created;
}

function startClientHeartbeat() {
  clientSessionClosed = false;
  stopClientHeartbeat();
  void sendClientSessionSignal("heartbeat");
  clientHeartbeatTimer = window.setInterval(() => {
    void sendClientSessionSignal("heartbeat");
  }, CLIENT_HEARTBEAT_INTERVAL_MS);
}

function stopClientHeartbeat() {
  if (!clientHeartbeatTimer) {
    return;
  }

  window.clearInterval(clientHeartbeatTimer);
  clientHeartbeatTimer = 0;
}

function handleClientSessionPageHide() {
  if (clientSessionClosed) {
    return;
  }

  clientSessionClosed = true;
  stopClientHeartbeat();
  sendClientSessionLeaveBeacon();
}

function handleClientSessionPageShow() {
  if (!clientSessionClosed && clientHeartbeatTimer) {
    return;
  }

  startClientHeartbeat();
}

async function sendClientSessionSignal(action) {
  if (!clientSessionId) {
    return;
  }

  try {
    await fetch("/api/client-session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sessionId: clientSessionId,
        action,
      }),
      keepalive: action === "leave",
    });
  } catch {
    // Ignore transient session sync failures. A missed heartbeat will be cleaned up server-side.
  }
}

function sendClientSessionLeaveBeacon() {
  if (!clientSessionId) {
    return;
  }

  const payload = JSON.stringify({
    sessionId: clientSessionId,
    action: "leave",
  });

  if (navigator.sendBeacon) {
    const blob = new Blob([payload], { type: "application/json" });
    navigator.sendBeacon("/api/client-session", blob);
    return;
  }

  void sendClientSessionSignal("leave");
}

async function loadDefaults(force = false) {
  await runWithButton(els.healthButton, force ? "重新读取中..." : "读取中...", async () => {
    const data = await request("/api/health");
    state.runtimeDefaults = data.defaults;

    fillRuntimeField(els.textApiBaseUrl, data.defaults.textApi.baseUrl, force);
    fillRuntimeField(els.textApiKey, data.defaults.textApi.apiKey, force);
    fillRuntimeField(els.textApiModel, data.defaults.textApi.model, force);
    fillRuntimeField(els.openaiBaseUrl, data.defaults.openai.baseUrl, force);
    fillRuntimeField(els.openaiApiKey, data.defaults.openai.apiKey, force);
    fillRuntimeField(els.openaiModel, data.defaults.openai.model, force);

    setStatus(force ? "已按 .env 默认值重填配置。" : "已读取默认配置。");
  });
}

async function handlePlan() {
  const documentText = els.documentText.value.trim();
  if (!documentText) {
    setStatus("请先粘贴或上传文档内容。", true);
    return;
  }

  renderPlanningState();

  await runWithButton(els.planButton, "生成中...", async () => {
    const requestedVisualDirection = els.visualDirection.value.trim();
    const data = await request("/api/plan", {
      method: "POST",
      body: JSON.stringify({
        documentText,
        audience: els.audience.value.trim(),
        targetSlideCount: Number(els.targetSlides.value),
        visualDirection: requestedVisualDirection,
        runtimeConfig: collectRuntimeConfig(),
      }),
    });

    state.deck = data.plan;
    els.visualDirection.value = data.plan.visualDirection || requestedVisualDirection;
    renderDeck();
    saveAppState();

    const summaryParts = [
      `已生成 ${data.plan.slides.length} 页结构。`,
      data.plan.plannerNotes || "",
      data.plan.visualDirection ? `风格建议已回填：${data.plan.visualDirection}。` : "",
      data.runtimeConfigSummary?.textApiConfigured
        ? `Text API 模型：${data.runtimeConfigSummary.textApiModel}。`
        : "未配置 Text API，已使用本地兜底规划。",
    ].filter(Boolean);

    setStatus(summaryParts.join(" "));
  });
}

async function handleLocalFile(event) {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  try {
    const lower = file.name.toLowerCase();

    if ([".txt", ".md", ".markdown", ".text"].some((ext) => lower.endsWith(ext))) {
      els.documentText.value = await file.text();
      saveAppState();
      setStatus(`已加载 ${file.name}。`);
      return;
    }

    if (lower.endsWith(".docx") || lower.endsWith(".pdf")) {
      setStatus(`正在解析 ${file.name}...`, false, true);
      const data = await request("/api/parse-document", {
        method: "POST",
        body: JSON.stringify({
          filename: file.name,
          base64Data: await fileToBase64(file),
        }),
      });

      els.documentText.value = data.text || "";
      saveAppState();
      setStatus(`已解析 ${file.name}，现在可以生成大纲。`);
      return;
    }

    setStatus(`暂不支持该文件类型：${file.name}`, true);
  } catch (error) {
    setStatus(`读取文件失败：${error.message}`, true);
  } finally {
    event.target.value = "";
  }
}

async function handleGenerateAllImages() {
  if (!state.deck?.slides?.length) {
    setStatus("请先生成大纲，再批量生图。", true);
    return;
  }

  await runWithButton(els.generateAllImages, "生成中...", async () => {
    setStatus("正在批量生成图片...", false, true);

    for (let index = 0; index < state.deck.slides.length; index += 1) {
      updateSlideFromInputs(index);
      await generateSlideImage(index);
    }

    saveAppState();
    setStatus("整套图片已生成完成。");
  });
}

async function handleExport() {
  if (!state.deck?.slides?.length) {
    setStatus("还没有可导出的内容，请先生成大纲。", true);
    return;
  }

  syncDeckFromDom();
  saveAppState();

  await runWithButton(els.exportButton, "导出中...", async () => {
    setStatus("正在导出 PPT...", false, true);

    const data = await request("/api/export-ppt", {
      method: "POST",
      body: JSON.stringify({
        deck: state.deck,
        exportOptions: collectExportOptions(),
      }),
    });

    els.downloadBox.innerHTML = `
      <strong>导出完成。</strong>
      <a href="${data.webPath}" target="_blank" rel="noreferrer">${escapeHtml(data.deckPath)}</a>
    `;
    saveAppState();
    setStatus(data.warning ? `导出完成。${data.warning}` : "导出完成。");
  });
}

function renderPlanningState() {
  els.downloadBox.innerHTML = "";
  els.deckMeta.innerHTML = `
    <strong>正在生成 deck 结构...</strong>
    <br />
    Text API 正在分析章节和页面逻辑。
  `;
  els.deckMeta.classList.add("is-loading");
  els.slidesRoot.innerHTML = `
    <div class="loading-state">
      <div class="loading-spinner" aria-hidden="true"></div>
      <p>正在生成大纲并准备页面规划...</p>
    </div>
  `;
  setStatus("正在生成大纲...", false, true);
}

function renderDeck() {
  const deck = state.deck;
  els.slidesRoot.innerHTML = "";
  els.deckMeta.classList.remove("is-loading");

  if (!deck?.slides?.length) {
    els.deckMeta.textContent = "还没有 deck。先点击“生成大纲”。";
    return;
  }

  const sourceSections = Array.isArray(deck.sourceSections)
    ? deck.sourceSections.map((item) => item.heading).filter(Boolean).join(" / ")
    : "";

  els.deckMeta.innerHTML = `
    <strong>${escapeHtml(deck.title || "Untitled Deck")}</strong>
    <br />
    ${escapeHtml(deck.subtitle || deck.visualDirection || "")}
    <br />
    来源章节：${escapeHtml(sourceSections || "未返回")}
  `;

  deck.slides.forEach((slide, index) => {
    const fragment = els.slideTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".slide-card");
    card.dataset.index = String(index);

    fragment.querySelector(".slide-index").textContent = `Slide ${index + 1}`;
    fragment.querySelector(".slide-kind").textContent = slide.narrativeRole || (index === 0 ? "cover" : "content");

    const title = fragment.querySelector(".slide-title");
    const subtitle = fragment.querySelector(".slide-subtitle");
    const bullets = fragment.querySelector(".slide-bullets");
    const role = fragment.querySelector(".slide-role");
    const designIntent = fragment.querySelector(".slide-design-intent");
    const layoutLogic = fragment.querySelector(".slide-layout-logic");
    const textPlacement = fragment.querySelector(".slide-text-placement");
    const prompt = fragment.querySelector(".slide-prompt");
    const regenerateButton = fragment.querySelector(".regenerate-button");
    const copyPromptButton = fragment.querySelector(".copy-prompt-button");
    const uploadReferenceButton = fragment.querySelector(".upload-reference-button");
    const clearReferenceButton = fragment.querySelector(".clear-reference-button");
    const uploadImageButton = fragment.querySelector(".upload-image-button");
    const clearImageButton = fragment.querySelector(".clear-image-button");
    const referenceInput = fragment.querySelector(".slide-reference-input");
    const imageInput = fragment.querySelector(".slide-image-input");

    title.value = slide.title || "";
    subtitle.value = slide.subtitle || "";
    bullets.value = Array.isArray(slide.bullets) ? slide.bullets.join("\n") : "";
    role.value = slide.narrativeRole || (index === 0 ? "cover" : "content");
    designIntent.value = slide.designIntent || "";
    layoutLogic.value = slide.layoutLogic || "";
    textPlacement.value = slide.textPlacement || (index === 0 ? "left lower third" : "left side");
    prompt.value = slide.imagePrompt || "";

    renderSlideReferenceState(card, slide);
    renderSlidePreview(card, slide);

    for (const input of [title, subtitle, bullets, role, designIntent, layoutLogic, textPlacement]) {
      input.addEventListener("input", () => {
        handleStructuredSlideFieldInput(index);
      });
    }

    prompt.addEventListener("input", () => {
      updateSlideFromInputs(index);
      saveAppState();
    });

    regenerateButton.addEventListener("click", async () => {
      updateSlideFromInputs(index);
      saveAppState();
      await runWithButton(regenerateButton, "生成中...", () => generateSlideImage(index));
    });

    copyPromptButton.addEventListener("click", async () => {
      updateSlideFromInputs(index);
      await copySlidePrompt(index);
    });

    uploadReferenceButton.addEventListener("click", () => {
      referenceInput.click();
    });

    clearReferenceButton.addEventListener("click", () => {
      slide.referenceImageDataUrl = null;
      slide.referenceImageRemoteUrl = "";
      slide.referenceImageName = "";
      renderSlideReferenceState(card, slide);
      renderSlidePreview(card, slide);
      saveAppState();
      setStatus(`已清空第 ${index + 1} 页参考图。`);
    });

    referenceInput.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) {
        return;
      }

      try {
        slide.referenceImageDataUrl = await fileToDataUrl(file);
        slide.referenceImageRemoteUrl = "";
        slide.referenceImageName = file.name;
        renderSlideReferenceState(card, slide);
        renderSlidePreview(card, slide);
        saveAppState();
        setStatus(`第 ${index + 1} 页参考图已上传，下一次生成会自动带入。`);
      } catch (error) {
        setStatus(`上传参考图失败：${error.message}`, true);
      } finally {
        referenceInput.value = "";
      }
    });

    uploadImageButton.addEventListener("click", () => {
      imageInput.click();
    });

    imageInput.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) {
        return;
      }

      try {
        slide.imageDataUrl = await fileToDataUrl(file);
        renderSlidePreview(card, slide, `已导入 ${file.name}`);
        saveAppState();
        setStatus(`第 ${index + 1} 页已导入成品图。`);
      } catch (error) {
        setStatus(`导入成品图失败：${error.message}`, true);
      } finally {
        imageInput.value = "";
      }
    });

    clearImageButton.addEventListener("click", () => {
      slide.imageDataUrl = null;
      renderSlidePreview(card, slide);
      saveAppState();
      setStatus(`已清空第 ${index + 1} 页成品图。`);
    });

    els.slidesRoot.appendChild(fragment);
  });
}

function renderSlideReferenceState(card, slide) {
  const status = card.querySelector(".reference-image-status");
  const preview = card.querySelector(".reference-image-preview");

  if (!status || !preview) {
    return;
  }

  if (slide.referenceImageDataUrl) {
    status.textContent = slide.referenceImageName
      ? `参考图：${slide.referenceImageName}${slide.referenceImageRemoteUrl ? "（已就绪）" : "（待生成时自动上传）"}`
      : "已设置参考图";
    preview.src = slide.referenceImageDataUrl;
    preview.hidden = false;
    return;
  }

  status.textContent = "未设置参考图";
  preview.hidden = true;
  preview.removeAttribute("src");
}

function renderSlidePreview(card, slide, customCaption = "") {
  const preview = card.querySelector(".slide-preview");
  const caption = card.querySelector(".slide-preview-caption");

  if (!preview || !caption) {
    return;
  }

  if (slide.imageDataUrl) {
    preview.src = slide.imageDataUrl;
    caption.textContent = customCaption || "预览已生成";
    return;
  }

  if (slide.referenceImageDataUrl) {
    preview.src = slide.referenceImageDataUrl;
    caption.textContent = customCaption || `参考图预览${slide.referenceImageName ? `：${slide.referenceImageName}` : ""}`;
    return;
  }

  preview.removeAttribute("src");
  caption.textContent = customCaption || "还没有图片";
}

function syncDeckFromDom() {
  if (!state.deck) {
    return;
  }

  state.deck.title = inferDeckTitle();
  state.deck.visualDirection = els.visualDirection.value.trim();
  state.deck.slides.forEach((_, index) => updateSlideFromInputs(index));
}

function inferDeckTitle() {
  return state.deck?.slides?.[0]?.title || state.deck?.title || "自动生成演示稿";
}

function updateSlideFromInputs(index) {
  const card = els.slidesRoot.querySelector(`.slide-card[data-index="${index}"]`);
  if (!card || !state.deck) {
    return;
  }

  const slide = state.deck.slides[index];
  slide.title = card.querySelector(".slide-title").value.trim();
  slide.subtitle = card.querySelector(".slide-subtitle").value.trim();
  slide.bullets = card
    .querySelector(".slide-bullets")
    .value.split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
  slide.narrativeRole = card.querySelector(".slide-role").value.trim();
  slide.designIntent = card.querySelector(".slide-design-intent").value.trim();
  slide.layoutLogic = card.querySelector(".slide-layout-logic").value.trim();
  slide.textPlacement = card.querySelector(".slide-text-placement").value.trim();
  slide.imagePrompt = card.querySelector(".slide-prompt").value.trim();
}

function handleVisualDirectionInput() {
  if (!state.deck?.slides?.length) {
    return;
  }

  state.deck.visualDirection = els.visualDirection.value.trim();
  regenerateAllSlidePrompts();
  saveAppState();
}

function handleStructuredSlideFieldInput(index) {
  if (!state.deck?.slides?.length) {
    return;
  }

  updateSlideFromInputs(index);
  regenerateSlidePrompt(index);

  if (index === 0) {
    state.deck.title = inferDeckTitle();
    regenerateAllSlidePrompts();
  }

  saveAppState();
}

function regenerateAllSlidePrompts() {
  if (!state.deck?.slides?.length) {
    return;
  }

  state.deck.slides.forEach((_, index) => regenerateSlidePrompt(index));
}

function regenerateSlidePrompt(index) {
  const card = els.slidesRoot.querySelector(`.slide-card[data-index="${index}"]`);
  const slide = state.deck?.slides?.[index];
  if (!card || !slide) {
    return;
  }

  slide.imagePrompt = buildSlideImagePrompt(slide, els.visualDirection.value.trim());
  card.querySelector(".slide-prompt").value = slide.imagePrompt;
}

function buildSlideImagePrompt(slide, visualDirection) {
  const bullets = Array.isArray(slide.bullets)
    ? slide.bullets.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 4)
    : [];

  return [
    "请生成一张完整的演示页面图片，并直接把页面文字一起设计进去。",
    "提示词中固定按 16:9 比例理解页面构图。",
    "请按照完整幻灯片页面来组织画面，适合电脑屏幕和投影展示，不要做成方形海报，也不要做成竖版封面。",
    "必须输出无白边、无留边、整页铺满的 16:9 PPT 页面，不要在画面左右或上下留下白色边框。",
    "16:9 presentation slide prompt constraint, landscape, full-slide layout, edge-to-edge, full bleed, no white borders, no margins, not square, not poster.",
    slide.title ? `页面主标题：${slide.title}。` : "",
    slide.subtitle ? `页面副标题或补充说明：${slide.subtitle}。` : "",
    bullets.length ? `需要在页面中展示的要点：${bullets.join("；")}。` : "",
    `整体风格：${visualDirection || "现代编辑感、高级、有氛围、适合演示汇报"}。`,
    slide.designIntent ? `设计意图：${slide.designIntent}。` : "",
    slide.layoutLogic ? `排版逻辑：${slide.layoutLogic}。` : "",
    slide.textPlacement ? `主要文字落点：${slide.textPlacement}。` : "",
    "构图要由页面逻辑驱动，而不是硬套固定模板。",
    "请把标题、副标题和要点直接设计成干净、可读的演示稿文字。",
    "不要添加水印、无关 logo 或随机额外 UI 文案。",
    "整体要像高完成度的正式演示页面，具有层次、焦点和画面深度。",
  ]
    .filter(Boolean)
    .join(" ");
}

async function generateSlideImage(index) {
  const slide = state.deck?.slides?.[index];
  const card = els.slidesRoot.querySelector(`.slide-card[data-index="${index}"]`);
  if (!slide || !card) {
    return;
  }

  renderSlidePreview(card, slide, "正在生成图片...");

  try {
    const data = await request("/api/generate-image", {
      method: "POST",
      body: JSON.stringify({
        slide,
        deckTitle: state.deck.title,
        visualDirection: els.visualDirection.value.trim(),
        imageSize: els.imageSize.value,
        runtimeConfig: collectRuntimeConfig(),
      }),
    });

    slide.imageDataUrl = data.imageDataUrl;
    slide.imagePrompt = data.finalPrompt;
    if (data.referenceImageUrl) {
      slide.referenceImageRemoteUrl = data.referenceImageUrl;
    }
    card.querySelector(".slide-prompt").value = data.finalPrompt;
    renderSlideReferenceState(card, slide);
    renderSlidePreview(card, slide, data.source === "openai" ? "预览已生成" : data.warning || "占位预览");
    saveAppState();
    setStatus(`第 ${index + 1} 页图片已更新。${data.warning ? ` ${data.warning}` : ""}`);
  } catch (error) {
    renderSlidePreview(card, slide, "图片生成失败");
    setStatus(`第 ${index + 1} 页图片生成失败：${error.message}`, true);
  }
}

async function copySlidePrompt(index) {
  const slide = state.deck?.slides?.[index];
  if (!slide) {
    return;
  }

  const payload = [
    `标题：${slide.title || ""}`,
    slide.subtitle ? `副标题：${slide.subtitle}` : "",
    slide.narrativeRole ? `叙事角色：${slide.narrativeRole}` : "",
    slide.designIntent ? `设计意图：${slide.designIntent}` : "",
    slide.layoutLogic ? `排版逻辑：${slide.layoutLogic}` : "",
    slide.textPlacement ? `文字落点：${slide.textPlacement}` : "",
    "",
    "最终图片提示词：",
    slide.imagePrompt || "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    await navigator.clipboard.writeText(payload);
    setStatus(`已复制第 ${index + 1} 页提示词。`);
  } catch {
    setStatus("复制失败，请手动复制。", true);
  }
}

function syncCoverStyleToSlides() {
  if (!state.deck?.slides?.length) {
    setStatus("请先生成 deck。", true);
    return;
  }

  updateSlideFromInputs(0);
  const cover = state.deck.slides[0];
  const suffix = [
    cover.imagePrompt,
    cover.designIntent ? `保持与封面相同的视觉家族感：${cover.designIntent}。` : "",
    cover.layoutLogic ? `延续同一套高层视觉语言，但按各页排版逻辑调整：${cover.layoutLogic}。` : "",
  ]
    .filter(Boolean)
    .join(" ");

  state.deck.slides.forEach((slide, index) => {
    if (index === 0) {
      return;
    }

    if (!slide.imagePrompt.includes("保持与封面相同的视觉家族感")) {
      slide.imagePrompt = `${slide.imagePrompt} ${suffix}`.trim();
    }
  });

  renderDeck();
  saveAppState();
  setStatus("已把封面视觉语言同步到整套页面。");
}

function collectRuntimeConfig() {
  return {
    textApi: {
      baseUrl: els.textApiBaseUrl.value.trim(),
      apiKey: els.textApiKey.value.trim(),
      model: els.textApiModel.value.trim(),
    },
    openai: {
      baseUrl: els.openaiBaseUrl.value.trim(),
      apiKey: els.openaiApiKey.value.trim(),
      model: els.openaiModel.value.trim(),
      imageSize: els.imageSize.value,
    },
    design: {
      markdown: "",
    },
  };
}

function collectExportOptions() {
  return {
    mode: els.exportMode.value,
  };
}

function hydrateFromStorage() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return;
    }

    const saved = JSON.parse(raw);
    els.documentText.value = saved.documentText || "";
    els.audience.value = saved.audience || els.audience.value;
    els.targetSlides.value = saved.targetSlides || els.targetSlides.value;
    els.visualDirection.value = saved.visualDirection || els.visualDirection.value;
    els.imageSize.value = saved.imageSize || els.imageSize.value;
    els.exportMode.value = saved.exportMode || els.exportMode.value;

    if (saved.deck && Array.isArray(saved.deck.slides)) {
      state.deck = saved.deck;
      renderDeck();
      setStatus("已恢复上次草稿。");
    }

    if (saved.downloadHtml) {
      els.downloadBox.innerHTML = saved.downloadHtml;
    }
  } catch {
    storage.removeItem(STORAGE_KEY);
  }
}

function saveAppState() {
  try {
    syncDeckFromDom();
    const payload = {
      documentText: els.documentText.value,
      audience: els.audience.value,
      targetSlides: els.targetSlides.value,
      visualDirection: els.visualDirection.value,
      imageSize: els.imageSize.value,
      exportMode: els.exportMode.value,
      deck: state.deck,
      downloadHtml: els.downloadBox.innerHTML,
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore persistence failures.
  }
}

function topLevelPersistedInputs() {
  return [
    els.documentText,
    els.audience,
    els.targetSlides,
    els.visualDirection,
    els.imageSize,
    els.exportMode,
  ];
}

async function runWithButton(button, busyLabel, task) {
  const idleLabel = button.textContent;
  button.disabled = true;
  button.classList.add("is-busy");
  button.textContent = busyLabel;

  try {
    await task();
  } catch (error) {
    setStatus(error.message || "操作失败。", true);
  } finally {
    button.disabled = false;
    button.classList.remove("is-busy");
    button.textContent = idleLabel;
  }
}

function fillRuntimeField(element, value, force) {
  if (force || !element.value.trim()) {
    element.value = value || "";
  }
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "content-type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  const raw = await response.text();
  const data = raw ? JSON.parse(raw) : {};

  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

function setStatus(message, isError = false, isBusy = false) {
  els.statusBox.textContent = message;
  els.statusBox.classList.toggle("is-error", isError);
  els.statusBox.classList.toggle("is-busy", isBusy && !isError);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function fileToBase64(file) {
  const buffer = await file.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

async function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read image"));
    reader.readAsDataURL(file);
  });
}
