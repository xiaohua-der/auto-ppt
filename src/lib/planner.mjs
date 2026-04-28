const DEFAULT_TARGET_SLIDES = 6;
const MAX_SOURCE_CHARS = 18000;

import { loadDesignContext } from "./design.mjs";

export async function buildDeckPlan({
  documentText,
  audience,
  visualDirection,
  targetSlideCount,
  runtimeConfig,
}) {
  const cleanTarget = clampSlideCount(targetSlideCount);
  const canUseQwen = Boolean(runtimeConfig?.textApi?.apiKey && runtimeConfig?.textApi?.model);
  const designContext = await loadDesignContext(runtimeConfig?.design?.markdown);

  const sectionAnalysis = await analyzeDocumentSections({
    documentText,
    runtimeConfig,
    canUseQwen,
    designContext,
  });

  if (canUseQwen) {
    try {
      const plan = await buildDeckPlanWithQwen({
        documentText,
        audience,
        visualDirection,
        targetSlideCount: cleanTarget,
        runtimeConfig,
        sectionAnalysis,
        designContext,
      });
      const localizedPlan = await ensurePlanUsesChinese({
        plan,
        runtimeConfig,
        designContext,
      });
      const balancedPlan = rebalancePlanSlideCount({
        plan: localizedPlan,
        documentText,
        audience,
        visualDirection,
        targetSlideCount: cleanTarget,
        sectionAnalysis,
        designContext,
      });

      return finalizePlan({
        ...balancedPlan,
        plannerNotes:
          balancedPlan.plannerNotes ||
          `Text API 已结合 ${sectionAnalysis.method} 完成章节感知规划，共识别 ${sectionAnalysis.sections.length} 个来源章节。${designContext.loaded ? " 已参考 DESIGN.md。" : ""}`,
        sourceSections: sectionAnalysis.sections,
      });
    } catch (error) {
      console.warn("[planner] Text API plan generation failed, falling back to heuristic plan.", error);
      return finalizePlan(
        heuristicPlan({
          documentText,
          audience,
          visualDirection,
          targetSlideCount: cleanTarget,
          sectionAnalysis,
          designContext,
          plannerNotes: `Text API 规划失败，已切换到本地设计兜底。${summarizePlannerError(error)}`,
        }),
      );
    }
  }

  return finalizePlan(
    heuristicPlan({
      documentText,
      audience,
      visualDirection,
      targetSlideCount: cleanTarget,
      sectionAnalysis,
      designContext,
      plannerNotes: `未配置 Text API，已使用本地设计兜底规划，并识别出 ${sectionAnalysis.sections.length} 个来源章节。${designContext.loaded ? " 已参考 DESIGN.md。" : ""}`,
    }),
  );
}

export async function localizeExistingDeck({ deck, runtimeConfig }) {
  const designContext = await loadDesignContext(runtimeConfig?.design?.markdown);
  const localizedPlan = await ensurePlanUsesChinese({
    plan: deck,
    runtimeConfig,
    designContext,
  });

  return {
    ...deck,
    ...localizedPlan,
    slides: Array.isArray(deck?.slides)
      ? deck.slides.map((slide, index) => ({
          ...slide,
          ...(Array.isArray(localizedPlan?.slides) ? localizedPlan.slides[index] || {} : {}),
          id: slide.id || `slide-${index + 1}`,
          imageDataUrl: typeof slide.imageDataUrl === "string" ? slide.imageDataUrl : null,
        }))
      : [],
  };
}

async function ensurePlanUsesChinese({ plan, runtimeConfig, designContext }) {
  const normalized = applyLocalChineseFallbacks(plan);

  if (!needsChineseLocalization(normalized)) {
    return normalized;
  }

  try {
    const translated = await translatePlanFieldsToChinese({
      plan: normalized,
      runtimeConfig,
      designContext,
    });

    return applyLocalChineseFallbacks({
      ...normalized,
      ...translated,
      slides: Array.isArray(translated?.slides) && translated.slides.length ? translated.slides : normalized.slides,
    });
  } catch {
    return normalized;
  }
}

async function analyzeDocumentSections({ documentText, runtimeConfig, canUseQwen, designContext }) {
  const heuristic = extractDocumentStructure(documentText);

  if (!canUseQwen) {
    return {
      ...heuristic,
      method: heuristic.sections.length ? "heuristic-headings" : "heuristic-fallback",
    };
  }

  try {
    const qwenSections = await buildSourceSectionsWithQwen({
      documentText,
      runtimeConfig,
      heuristic,
      designContext,
    });

    return {
      ...heuristic,
      ...qwenSections,
      method: "qwen-sections",
    };
  } catch (error) {
    return {
      ...heuristic,
      method: heuristic.sections.length ? "heuristic-headings" : "heuristic-fallback",
      notes: `Text API 章节提取失败：${summarizePlannerError(error)}`,
    };
  }
}

async function buildSourceSectionsWithQwen({ documentText, runtimeConfig, heuristic, designContext }) {
  const system = [
    "You are a document structuring assistant.",
    "Identify the source title, executive summary, and chapter-like sections.",
    "Return strict JSON only.",
    "Preserve the original section order.",
    "Merge noisy fragments into 3 to 8 practical sections when possible.",
  ].join(" ");

  const user = [
    "Analyze the following source document and extract a clean section structure.",
    "Return JSON in this shape:",
    "{",
    '  "title": "...",',
    '  "summary": "...",',
    '  "sections": [',
    "    {",
    '      "heading": "...",',
    '      "summary": "...",',
    '      "keyPoints": ["..."],',
    '      "sourceSnippet": "..."',
    "    }",
    "  ]",
    "}",
    "",
    "Rules:",
    "- Use the document language.",
    "- Keep explicit headings when present.",
    "- If the source is messy, infer meaningful chapters such as background, problem, solution, process, value, roadmap, conclusion.",
    "- keyPoints should have 2 to 4 concise bullets.",
    designContext.loaded ? "- Respect the attached DESIGN.md when deciding which sections deserve stronger visual emphasis or cleaner pacing." : "",
    "",
    designContext.loaded ? "Project DESIGN.md:" : "",
    designContext.loaded ? designContext.promptSnippet : "",
    "",
    "Heuristic heading hints:",
    JSON.stringify(heuristic.sections.slice(0, 8), null, 2),
    "",
    "Document:",
    truncateSource(documentText),
  ].join("\n");

  const content = await callChatJson({
    baseUrl: runtimeConfig.textApi.baseUrl,
    apiKey: runtimeConfig.textApi.apiKey,
    model: runtimeConfig.textApi.model,
    system,
    user,
  });

  return {
    titleCandidate: cleanText(content.title) || heuristic.titleCandidate,
    summary: cleanText(content.summary) || heuristic.summary,
    sections: normalizeSourceSections(content.sections, heuristic.sections),
  };
}

async function buildDeckPlanWithQwen({
  documentText,
  audience,
  visualDirection,
  targetSlideCount,
  runtimeConfig,
  sectionAnalysis,
  designContext,
}) {
  const system = [
    "你是一位资深演示策略师与视觉总监。",
    "请基于结构化源文档生成一份 PPT 页面规划。",
    "只返回严格 JSON，不要输出额外解释。",
    "第 1 页必须是封面页，因为它决定整套 deck 的视觉基调。",
    "每一页内容页都必须映射到一个或多个源章节。",
    "每一页都必须包含 imagePrompt，用于生成带完整版式和文字设计的整页演示图。",
    "不要强行套用 image-left、split 之类僵硬模板标签。",
    "除字段名外，所有字段内容默认使用简体中文。",
  ].join(" ");

  const user = [
    "请根据源文档生成 PPT 大纲与逐页设计规划。",
    `目标页数：${targetSlideCount} 页，包含封面页。`,
    `受众：${audience || "通用商业受众"}。`,
    visualDirection
      ? `用户提供的风格偏好：${visualDirection}。请把它当作可编辑偏好，必要时可以优化，但仍然必须在 visualDirection 字段里返回你认为更适合整套 deck 的整体风格建议。`
      : "用户没有提供风格偏好。请你自行判断，并在 visualDirection 字段里返回最适合整套 deck 的整体风格建议。",
    "",
    "请按下面的 JSON 结构返回：",
    "{",
    '  "title": "...",',
    '  "subtitle": "...",',
    '  "visualDirection": "...",',
    '  "plannerNotes": "...",',
    '  "palette": { "background": "#0B1020", "surface": "#141C33", "accent": "#5CE1E6", "accentSoft": "#92F1D7", "text": "#F6F8FF", "muted": "#A7B3D1" },',
    '  "slides": [',
    "    {",
    '      "title": "...",',
    '      "subtitle": "...",',
    '      "bullets": ["..."],',
    '      "speakerNotes": ["..."],',
    '      "narrativeRole": "...",',
    '      "designIntent": "...",',
    '      "layoutLogic": "...",',
    '      "textPlacement": "...",',
    '      "imagePrompt": "..."',
    "    }",
    "  ]",
    "}",
    "",
    "规则：",
    "- 封面页要概括整套内容的叙事开场，不要机械重复某个章节标题。",
    "- visualDirection 必须始终存在，并且内容必须使用简体中文，描述整套 deck 的整体风格建议，方便用户后续继续手动修改。",
    "- plannerNotes、designIntent、layoutLogic、textPlacement、imagePrompt 这些字段内容也必须使用简体中文。",
    "- 后续内容页要尽量遵循源文档章节顺序展开。",
    "- bullets 要简洁、面向受众，并适合直接放进页面图中的排版文字。",
    "- 每页使用 3 到 5 条 bullets。",
    '- designIntent 要解释这一页为什么要这样设计，包括视觉层级、情绪节奏、重点关系和页面气质。',
    '- layoutLogic 要用自然语言描述构图与版式，比如“全出血主视觉，左上保留紧凑文字区”。',
    '- textPlacement 也要用自然语言描述文字落点，比如“左下三分之一”“底部横带”“右侧竖列”“中央覆盖”。',
    "- imagePrompt 要结合 designIntent 和 layoutLogic，明确描述标题、副标题、要点应如何出现在生成页面图中，并且内容必须为简体中文。",
    designContext.loaded ? "- 请遵循附带的 DESIGN.md，把它作为这个项目的默认设计系统。" : "",
    "- 如果源章节多于页数，请智能合并相邻章节。",
    "- 如果源章节少于页数，请扩展最重要的章节并补充更深一层的解释。",
    `- slides 数组长度必须尽量等于 ${targetSlideCount}；除非源内容极短，否则不要只返回 1 页。`,
    "- 如果原文是一整段长文本，也要主动拆成背景、发展、问题、方案、价值、总结等多页，而不是把整篇内容塞到一页。",
    "",
    designContext.loaded ? "项目 DESIGN.md：" : "",
    designContext.loaded ? designContext.promptSnippet : "",
    "",
    "结构化源章节：",
    JSON.stringify(sectionAnalysis.sections, null, 2),
    "",
    "源文档摘录：",
    truncateSource(documentText),
  ].join("\n");

  return callChatJson({
    baseUrl: runtimeConfig.textApi.baseUrl,
    apiKey: runtimeConfig.textApi.apiKey,
    model: runtimeConfig.textApi.model,
    system,
    user,
  });
}

async function translatePlanFieldsToChinese({ plan, runtimeConfig, designContext }) {
  const system = [
    "你是一名中文文案整理助手。",
    "你的任务是把 PPT 规划结果中的英文内容翻译并润色成自然、专业的简体中文。",
    "只返回严格 JSON，不要输出任何解释。",
    "保留原有 JSON 结构、字段名、数组长度和信息含义。",
  ].join(" ");

  const user = [
    "请把下面这份 PPT 规划中的英文内容改写为简体中文。",
    "要求：",
    "- 字段名保持不变。",
    "- 优先处理 visualDirection、plannerNotes、slides[].narrativeRole、slides[].designIntent、slides[].layoutLogic、slides[].textPlacement、slides[].imagePrompt。",
    "- 如果某个字段本来已经是自然的简体中文，就原样保留。",
    "- narrativeRole 可以翻译成简洁中文，例如：封面、背景、问题、方案、流程、价值、总结、内容页。",
    "- textPlacement 要翻译成自然中文，例如：左侧、右侧、左下三分之一、底部横带、中央覆盖、左侧竖列、右侧竖列。",
    designContext.loaded ? "- 保持与项目 DESIGN.md 一致的设计语言。" : "",
    "",
    "输入 JSON：",
    JSON.stringify(plan, null, 2),
  ]
    .filter(Boolean)
    .join("\n");

  return callChatJson({
    baseUrl: runtimeConfig.textApi.baseUrl,
    apiKey: runtimeConfig.textApi.apiKey,
    model: runtimeConfig.textApi.model,
    system,
    user,
  });
}

function heuristicPlan({
  documentText,
  audience,
  visualDirection,
  targetSlideCount,
  sectionAnalysis,
  designContext,
  plannerNotes,
}) {
  const title = sectionAnalysis.titleCandidate || inferTitle(documentText);
  const subtitle = sectionAnalysis.summary || inferSubtitle(documentText, audience);
  const palette = paletteFromDirection(visualDirection || documentText);
  const coverBullets = buildCoverBullets(sectionAnalysis, documentText);
  const contentSections = mapSectionsToSlides(
    sectionAnalysis.sections,
    Math.max(1, targetSlideCount - 1),
  );

  const slides = [
    {
      title,
      subtitle,
      bullets: coverBullets,
      speakerNotes: [
        "Frame the overall story and establish why the topic matters now.",
        "Use the first slide to lock the design language before refining later slides.",
      ],
      narrativeRole: "cover",
      designIntent:
        "Create a strong opening page that defines the visual family for the rest of the deck without feeling like a stock template.",
      layoutLogic:
        "Use a full-bleed image base with a protected title-safe zone and compact editable text layered in one calm region.",
      textPlacement: "left lower third",
      imagePrompt: buildImagePrompt({
        title,
        subtitle,
        bullets: coverBullets,
        visualDirection,
        designIntent:
          "Create a strong opening page that defines the visual family for the rest of the deck without feeling like a stock template.",
        layoutLogic:
          "Use a full-bleed image base with a protected title-safe zone and compact editable text layered in one calm region.",
        textPlacement: "left lower third",
        designContext,
      }),
    },
  ];

  contentSections.forEach((section, index) => {
    const summary = section.summary || summarizeParagraph(section.content);
    const narrativeRole = inferNarrativeRole(section, index);
    const textPlacement = suggestTextPlacement(index, section);
    const designIntent = inferDesignIntent(section, index);
    const layoutLogic = inferLayoutLogic(textPlacement, narrativeRole, summary);

    slides.push({
      title: section.heading || inferSectionTitle(section.content, index + 1),
      subtitle: summary,
      bullets: normalizeList(section.keyPoints, 4).length
        ? normalizeList(section.keyPoints, 4)
        : extractBullets(section.content),
      speakerNotes: [
        `Explain how this slide advances the narrative after the section "${section.heading || `Part ${index + 1}`}".`,
      ],
      narrativeRole,
      designIntent,
      layoutLogic,
      textPlacement,
      imagePrompt: buildImagePrompt({
        title: section.heading || `Section ${index + 1}`,
        subtitle: summary,
        bullets: normalizeList(section.keyPoints, 4).length
          ? normalizeList(section.keyPoints, 4)
          : extractBullets(section.content),
        visualDirection,
        designIntent,
        layoutLogic,
        textPlacement,
        designContext,
      }),
    });
  });

  return {
    title,
    subtitle,
    visualDirection:
      visualDirection || "现代编辑感、留白克制、主视觉突出、适合正式演示汇报",
    plannerNotes,
    palette,
    sourceSections: sectionAnalysis.sections,
    slides: slides.slice(0, targetSlideCount),
  };
}

function rebalancePlanSlideCount({
  plan,
  documentText,
  audience,
  visualDirection,
  targetSlideCount,
  sectionAnalysis,
  designContext,
}) {
  const slides = Array.isArray(plan?.slides) ? plan.slides.filter(Boolean) : [];
  const desiredCount = clampSlideCount(targetSlideCount);

  if (!desiredCount || slides.length >= desiredCount) {
    return plan;
  }

  const heuristic = heuristicPlan({
    documentText,
    audience,
    visualDirection: cleanText(plan?.visualDirection) || visualDirection,
    targetSlideCount: desiredCount,
    sectionAnalysis,
    designContext,
    plannerNotes: cleanText(plan?.plannerNotes) || "",
  });

  const merged = [];
  const seen = new Set();

  for (const slide of slides) {
    const key = slideDedupKey(slide);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(slide);
  }

  for (const slide of heuristic.slides) {
    if (merged.length >= desiredCount) {
      break;
    }

    const key = slideDedupKey(slide);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(slide);
  }

  let working = merged.slice();
  while (working.length < desiredCount) {
    const splitIndex = pickSplitCandidate(
      working.map((slide, index) => ({
        heading: slide.title || `Slide ${index + 1}`,
        summary: slide.subtitle || "",
        keyPoints: Array.isArray(slide.bullets) ? slide.bullets : [],
        content: [
          slide.subtitle,
          ...(Array.isArray(slide.bullets) ? slide.bullets : []),
          slide.designIntent,
          slide.layoutLogic,
        ]
          .filter(Boolean)
          .join("。"),
        depth: 2,
      })),
    );

    if (splitIndex === -1) {
      break;
    }

    const current = working[splitIndex];
    const splitSections = splitSection({
      heading: current.title || `Slide ${splitIndex + 1}`,
      summary: current.subtitle || "",
      keyPoints: Array.isArray(current.bullets) ? current.bullets : [],
      content: [
        current.subtitle,
        ...(Array.isArray(current.bullets) ? current.bullets : []),
        current.designIntent,
        current.layoutLogic,
      ]
        .filter(Boolean)
        .join("。"),
      depth: 2,
    });

    if (splitSections.length < 2) {
      break;
    }

    const rebuiltSlides = splitSections.map((section, partIndex) => {
      const role = splitIndex === 0 && partIndex === 0
        ? cleanText(current.narrativeRole) || "cover"
        : inferNarrativeRole(section, splitIndex + partIndex);
      const placement = cleanText(current.textPlacement) || suggestTextPlacement(splitIndex + partIndex, section);
      const designIntent = partIndex === 0
        ? cleanText(current.designIntent) || inferDesignIntent(section, splitIndex + partIndex)
        : inferDesignIntent(section, splitIndex + partIndex);
      const layoutLogic = partIndex === 0
        ? cleanText(current.layoutLogic) || inferLayoutLogic(placement, role, section.summary)
        : inferLayoutLogic(placement, role, section.summary);

      return {
        ...current,
        title: section.heading || current.title,
        subtitle: section.summary || current.subtitle,
        bullets: normalizeList(section.keyPoints, 4),
        narrativeRole: role,
        designIntent,
        layoutLogic,
        textPlacement: placement,
        imagePrompt: buildImagePrompt({
          title: section.heading || current.title,
          subtitle: section.summary || current.subtitle || "",
          bullets: normalizeList(section.keyPoints, 4),
          visualDirection: cleanText(plan?.visualDirection) || visualDirection,
          designIntent,
          layoutLogic,
          textPlacement: placement,
          designContext,
        }),
      };
    });

    working.splice(splitIndex, 1, ...rebuiltSlides);
  }

  return {
    ...plan,
    slides: working.slice(0, desiredCount),
  };
}

function slideDedupKey(slide) {
  return [
    cleanText(slide?.title),
    cleanText(slide?.subtitle),
    cleanText(slide?.narrativeRole),
  ]
    .filter(Boolean)
    .join("::");
}

function finalizePlan(plan) {
  const palette = normalizePalette(plan.palette || {});
  const title = cleanText(plan.title) || "AI 自动生成演示稿";
  const subtitle = cleanText(plan.subtitle);
  const visualDirection =
    cleanText(plan.visualDirection) ||
    "现代、清晰、高级、适合演示汇报";

  const slides = Array.isArray(plan.slides) ? plan.slides : [];
  const normalizedSlides = slides.slice(0, 12).map((slide, index) => {
    const narrativeRole = cleanText(slide.narrativeRole) || (index === 0 ? "cover" : "content");
    const designIntent =
      cleanText(slide.designIntent) ||
      (index === 0
        ? "用首页先定义整套 deck 的审美基调和视觉语言。"
        : "用明确的视觉层级让图片负责氛围，让文字负责逻辑。");
    const layoutLogic =
      cleanText(slide.layoutLogic) ||
      (index === 0
        ? "整页主视觉铺满画面，并保留一块稳定的标题安全区。"
        : "整页图片为主，文字区域避开画面主体焦点。");
    const textPlacement =
      cleanText(slide.textPlacement) ||
      (index === 0 ? "left lower third" : "left side");

    return {
      id: `slide-${index + 1}`,
      title: cleanText(slide.title) || `Slide ${index + 1}`,
      subtitle: cleanText(slide.subtitle),
      bullets: normalizeList(slide.bullets, 4),
      speakerNotes: normalizeList(slide.speakerNotes, 3),
      narrativeRole,
      designIntent,
      layoutLogic,
      textPlacement,
      imagePrompt:
        cleanText(slide.imagePrompt) ||
        buildImagePrompt({
          title: slide.title || `Slide ${index + 1}`,
          subtitle: slide.subtitle || "",
          bullets: slide.bullets || [],
          visualDirection,
          designIntent,
          layoutLogic,
          textPlacement,
          designContext,
        }),
      imageDataUrl: null,
    };
  });

  if (!normalizedSlides.length) {
    normalizedSlides.push({
      id: "slide-1",
      title,
      subtitle,
      bullets: [
        "粘贴或上传源文档",
        "生成章节感知大纲",
        "继续调整封面和页面视觉",
      ],
      speakerNotes: [],
      narrativeRole: "cover",
      designIntent: "做出一张能定义整套 deck 情绪和基调的开场页。",
      layoutLogic: "整页主视觉铺满画面，并保留稳定的标题安全区。",
      textPlacement: "左下三分之一",
      imagePrompt: buildImagePrompt({
        title,
        subtitle,
        bullets: [
          "粘贴或上传源文档",
          "生成章节感知大纲",
          "继续调整封面和页面视觉",
        ],
        visualDirection,
        designIntent: "做出一张能定义整套 deck 情绪和基调的开场页。",
        layoutLogic: "整页主视觉铺满画面，并保留稳定的标题安全区。",
        textPlacement: "左下三分之一",
        designContext,
      }),
      imageDataUrl: null,
    });
  }

  normalizedSlides[0].title = normalizedSlides[0].title || title;
  normalizedSlides[0].subtitle = normalizedSlides[0].subtitle || subtitle;
  normalizedSlides[0].narrativeRole = "cover";

  return {
    title,
    subtitle,
    visualDirection,
    plannerNotes: cleanText(plan.plannerNotes),
    palette,
    sourceSections: normalizeSourceSections(plan.sourceSections, []),
    slides: normalizedSlides,
  };
}

function applyLocalChineseFallbacks(plan) {
  if (!plan || typeof plan !== "object") {
    return plan;
  }

  return {
    ...plan,
    visualDirection: localizeCommonEnglish(plan.visualDirection),
    plannerNotes: localizeCommonEnglish(plan.plannerNotes),
    slides: Array.isArray(plan.slides)
      ? plan.slides.map((slide) => ({
          ...slide,
          narrativeRole: localizeNarrativeRole(slide?.narrativeRole),
          designIntent: localizeCommonEnglish(slide?.designIntent),
          layoutLogic: localizeCommonEnglish(slide?.layoutLogic),
          textPlacement: localizeTextPlacement(slide?.textPlacement),
          imagePrompt: localizeCommonEnglish(slide?.imagePrompt),
        }))
      : plan.slides,
  };
}

function needsChineseLocalization(plan) {
  const candidates = [
    plan?.visualDirection,
    plan?.plannerNotes,
    ...(Array.isArray(plan?.slides)
      ? plan.slides.flatMap((slide) => [
          slide?.narrativeRole,
          slide?.designIntent,
          slide?.layoutLogic,
          slide?.textPlacement,
          slide?.imagePrompt,
        ])
      : []),
  ]
    .filter(Boolean)
    .map((item) => String(item));

  return candidates.some(hasLikelyEnglishSentence);
}

function hasLikelyEnglishSentence(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }

  return /[A-Za-z]{4,}/.test(text) && !/[\u4e00-\u9fff]{2,}/.test(text);
}

function localizeNarrativeRole(value) {
  const text = String(value || "").trim();
  const lower = text.toLowerCase();

  if (!text) {
    return "";
  }
  if (/(^|[\s-_])(cover)([\s-_]|$)/i.test(lower)) {
    return "封面";
  }
  if (/(^|[\s-_])(context|background)([\s-_]|$)/i.test(lower)) {
    return "背景";
  }
  if (/(^|[\s-_])(problem|challenge)([\s-_]|$)/i.test(lower)) {
    return "问题";
  }
  if (/(^|[\s-_])(solution|strategy|approach)([\s-_]|$)/i.test(lower)) {
    return "方案";
  }
  if (/(^|[\s-_])(process|workflow|implementation)([\s-_]|$)/i.test(lower)) {
    return "流程";
  }
  if (/(^|[\s-_])(value|impact|benefit)([\s-_]|$)/i.test(lower)) {
    return "价值";
  }
  if (/(^|[\s-_])(closing|conclusion|summary|ending)([\s-_]|$)/i.test(lower)) {
    return "总结";
  }
  if (/(^|[\s-_])(content)([\s-_]|$)/i.test(lower)) {
    return "内容页";
  }

  return text;
}

function localizeTextPlacement(value) {
  const text = String(value || "").trim();
  const lower = text.toLowerCase();

  if (!text) {
    return "";
  }
  if (lower.includes("left lower third")) {
    return "左下三分之一";
  }
  if (lower.includes("right lower third")) {
    return "右下三分之一";
  }
  if (lower.includes("bottom band")) {
    return "底部横带";
  }
  if (lower.includes("center overlay")) {
    return "中央覆盖";
  }
  if (lower.includes("left vertical column")) {
    return "左侧竖列";
  }
  if (lower.includes("right vertical column")) {
    return "右侧竖列";
  }
  if (lower.includes("left side")) {
    return "左侧";
  }
  if (lower.includes("right side")) {
    return "右侧";
  }
  if (lower.includes("center")) {
    return "中央";
  }
  if (lower.includes("bottom")) {
    return "底部";
  }
  if (lower.includes("top")) {
    return "顶部";
  }

  return text;
}

function localizeCommonEnglish(value) {
  const text = String(value || "").trim();
  if (!text) {
    return text;
  }

  return text
    .replace(/full-bleed/gi, "全出血")
    .replace(/full-screen/gi, "全屏")
    .replace(/editorial/gi, "编辑感")
    .replace(/cinematic/gi, "电影感")
    .replace(/premium/gi, "高级")
    .replace(/hero visual/gi, "主视觉")
    .replace(/visual tone/gi, "视觉基调")
    .replace(/visual direction/gi, "整体风格")
    .replace(/negative space/gi, "留白")
    .replace(/text-safe zone/gi, "文字安全区")
    .replace(/compact text block/gi, "紧凑文字区")
    .replace(/focal image/gi, "焦点图像")
    .replace(/focal subject/gi, "视觉主体")
    .replace(/reading path/gi, "阅读路径")
    .replace(/calm whitespace/gi, "克制留白")
    .replace(/cover slide/gi, "封面页")
    .replace(/content slide/gi, "内容页");
}

function extractDocumentStructure(text) {
  const lines = String(text)
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/\t/g, " ").replace(/\s+$/g, ""));

  const nonEmpty = lines
    .map((line, index) => ({ line: line.trim(), index }))
    .filter((item) => item.line);

  const titleMeta = inferDocumentTitle(nonEmpty);
  const titleLineIndex = titleMeta?.index ?? -1;
  const intro = [];
  const sections = [];
  let current = null;

  for (let idx = 0; idx < nonEmpty.length; idx += 1) {
    const item = nonEmpty[idx];
    const previous = nonEmpty[idx - 1]?.line || "";
    const next = nonEmpty[idx + 1]?.line || "";

    if (item.index === titleLineIndex) {
      continue;
    }

    const headingMeta = detectHeading(item.line, previous, next);

    if (headingMeta) {
      if (current && current.contentLines.join(" ").trim()) {
        sections.push(finalizeSection(current));
      }
      current = {
        heading: headingMeta.text,
        contentLines: [],
        depth: headingMeta.level,
      };
      continue;
    }

    if (current) {
      current.contentLines.push(item.line);
    } else {
      intro.push(item.line);
    }
  }

  if (current && current.contentLines.join(" ").trim()) {
    sections.push(finalizeSection(current));
  }

  const fallbackSections = sections.length
    ? sections
    : buildFallbackSections(text, titleMeta?.text || inferTitle(text));

  return {
    titleCandidate: titleMeta?.text || inferTitle(text),
    summary: summarizeParagraph(intro.join(" ") || text),
    introText: intro.join("\n").trim(),
    sections: fallbackSections,
  };
}

function inferDocumentTitle(nonEmpty) {
  if (!nonEmpty.length) {
    return null;
  }

  for (let idx = 0; idx < Math.min(nonEmpty.length, 4); idx += 1) {
    const { line, index } = nonEmpty[idx];
    const md = line.match(/^#{1,2}\s+(.+)$/);
    if (md) {
      return { text: cleanHeadingText(md[1]), index };
    }
  }

  for (let idx = 0; idx < Math.min(nonEmpty.length, 3); idx += 1) {
    const { line, index } = nonEmpty[idx];
    if (looksLikeTitle(line)) {
      return { text: cleanHeadingText(line), index };
    }
  }

  return null;
}

function detectHeading(line, previous, next) {
  const markdown = line.match(/^(#{1,6})\s+(.+)$/);
  if (markdown) {
    return {
      text: cleanHeadingText(markdown[2]),
      level: markdown[1].length,
    };
  }

  const numbered = line.match(
    /^(?:section\s+\d+|chapter\s+\d+|part\s+\d+|[0-9]+(?:\.[0-9]+){0,2}|[ivxlcdm]+|[a-z]|[A-Z]|[一二三四五六七八九十百千]+|第[一二三四五六七八九十百千0-9]+[章节部分篇])(?:[)\].、．.\-:：]\s*|\s+)(.+)$/i,
  );
  if (numbered && looksLikeHeadingBody(numbered[1])) {
    return {
      text: cleanHeadingText(numbered[1]),
      level: inferHeadingLevel(line),
    };
  }

  if (COMMON_SECTION_HEADINGS.has(normalizeHeadingKey(line))) {
    return { text: cleanHeadingText(line), level: 2 };
  }

  if (looksLikeStandaloneHeading(line, previous, next)) {
    return { text: cleanHeadingText(line), level: 2 };
  }

  return null;
}

function finalizeSection(section) {
  const content = section.contentLines.join(" ").replace(/\s+/g, " ").trim();
  return {
    heading: section.heading,
    summary: summarizeParagraph(content),
    keyPoints: extractBullets(content),
    content,
    depth: section.depth,
  };
}

function buildFallbackSections(text, title) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const seed = paragraphs.length
    ? paragraphs
    : text
        .replace(/\s+/g, " ")
        .split(/[.!?;:。！？；：]/)
        .map((item) => item.trim())
        .filter((item) => item.length > 10);

  if (!seed.length) {
    return [
      {
        heading: title || "概览",
        summary: "等待源文档内容",
        keyPoints: ["请先粘贴或上传源文档"],
        content: "请先粘贴或上传源文档，以生成章节感知的大纲。",
        depth: 1,
      },
    ];
  }

  return seed.slice(0, 6).map((content, index) => ({
    heading: inferSemanticHeading(content, index),
    summary: summarizeParagraph(content),
    keyPoints: extractBullets(content),
    content,
    depth: 2,
  }));
}

function mapSectionsToSlides(sections, targetCount) {
  const normalized = normalizeSourceSections(sections, []);
  if (!normalized.length) {
    return buildFallbackSections("", "Overview").slice(0, targetCount);
  }

  let working = normalized.map((section) => ({ ...section }));

  while (working.length < targetCount) {
    const splitIndex = pickSplitCandidate(working);
    if (splitIndex === -1) {
      break;
    }
    const split = splitSection(working[splitIndex]);
    working.splice(splitIndex, 1, ...split);
  }

  while (working.length > targetCount) {
    const mergeIndex = pickMergeCandidate(working);
    const merged = mergeSections(working[mergeIndex], working[mergeIndex + 1]);
    working.splice(mergeIndex, 2, merged);
  }

  return working.slice(0, targetCount);
}

function splitSection(section) {
  const paragraphs = section.content
    .split(/\n{2,}/)
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const units = paragraphs.length > 1
    ? paragraphs
    : section.content
        .split(/[.!?;:。！？；：]/)
        .map((item) => item.trim())
        .filter((item) => item.length > 8);

  if (units.length < 2) {
    return [section];
  }

  const pivot = Math.ceil(units.length / 2);
  const firstContent = units.slice(0, pivot).join(". ");
  const secondContent = units.slice(pivot).join(". ");

  return [
    {
      heading: section.heading,
      summary: summarizeParagraph(firstContent),
      keyPoints: extractBullets(firstContent),
      content: firstContent,
      depth: section.depth,
    },
    {
      heading: `${section.heading} - Detail`,
      summary: summarizeParagraph(secondContent),
      keyPoints: extractBullets(secondContent),
      content: secondContent,
      depth: section.depth,
    },
  ];
}

function mergeSections(first, second) {
  const content = [first.content, second.content].filter(Boolean).join(" ");
  return {
    heading: first.heading === second.heading
      ? first.heading
      : `${first.heading} / ${second.heading}`,
    summary: summarizeParagraph(content),
    keyPoints: extractBullets(content),
    content,
    depth: Math.min(first.depth || 2, second.depth || 2),
  };
}

function pickSplitCandidate(sections) {
  let bestIndex = -1;
  let bestScore = 0;

  sections.forEach((section, index) => {
    const score = section.content.length;
    const hasManyBullets = extractBullets(section.content).length >= 4;
    if (score > bestScore && hasManyBullets) {
      bestIndex = index;
      bestScore = score;
    }
  });

  return bestIndex;
}

function pickMergeCandidate(sections) {
  let bestIndex = 0;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let index = 0; index < sections.length - 1; index += 1) {
    const score = sections[index].content.length + sections[index + 1].content.length;
    if (score < bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }

  return bestIndex;
}

function normalizeSourceSections(value, fallback) {
  const source = Array.isArray(value) && value.length ? value : fallback;
  return source
    .map((section, index) => ({
      heading: cleanText(section.heading) || `Section ${index + 1}`,
      summary: cleanText(section.summary),
      keyPoints: normalizeList(section.keyPoints || section.bullets, 4),
      content: cleanText(section.content || section.sourceSnippet || section.summary),
      depth: Number.isFinite(section.depth) ? section.depth : 2,
    }))
    .filter((section) => section.heading || section.content)
    .map((section) => ({
      ...section,
      summary: section.summary || summarizeParagraph(section.content),
      keyPoints: section.keyPoints.length ? section.keyPoints : extractBullets(section.content),
    }));
}

async function callChatJson({ baseUrl, apiKey, model, system, user }) {
  const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  const basePayload = {
    model,
    temperature: 0.3,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };

  let json;

  try {
    json = await postChat(url, apiKey, {
      ...basePayload,
      response_format: { type: "json_object" },
    });
  } catch (error) {
    json = await postChat(url, apiKey, basePayload, error.message);
  }

  const content = readChatMessageText(json?.choices?.[0]?.message?.content);
  if (!content) {
    throw new Error("Empty text API response");
  }

  const candidate = extractJson(content);
  const direct = tryParseJson(candidate);
  if (direct.ok) {
    return direct.value;
  }

  const locallyRepaired = repairJsonStringLocally(candidate);
  const localResult = tryParseJson(locallyRepaired);
  if (localResult.ok) {
    return localResult.value;
  }

  const remotelyRepaired = await repairJsonWithTextApi({
    url,
    apiKey,
    model,
    brokenJson: candidate,
    parseError: direct.error,
  });

  const repairedCandidate = repairJsonStringLocally(extractJson(remotelyRepaired));
  const remoteResult = tryParseJson(repairedCandidate);
  if (remoteResult.ok) {
    return remoteResult.value;
  }

  throw new Error(
    `上游模型返回了格式损坏的 JSON。原始错误：${summarizeJsonParseError(
      direct.error,
    )}；修复后仍无效：${summarizeJsonParseError(remoteResult.error)}`,
  );
}

function extractJson(content) {
  const trimmed = stripJsonCodeFence(String(content).trim());
  const start = trimmed.indexOf("{");
  if (start === -1) {
    return trimmed;
  }

  let depth = 0;
  let inString = false;
  let escaping = false;

  for (let index = start; index < trimmed.length; index += 1) {
    const char = trimmed[index];

    if (inString) {
      if (escaping) {
        escaping = false;
      } else if (char === "\\") {
        escaping = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(start, index + 1);
      }
    }
  }

  return trimmed.slice(start);
}

async function postChat(url, apiKey, payload, previousMessage = "") {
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
    throw new Error(
      previousMessage ? `${previousMessage}; ${text}` : `Text API ${response.status}: ${text}`,
    );
  }

  return response.json();
}

function readChatMessageText(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (typeof part?.text === "string") {
          return part.text;
        }
        if (typeof part?.content === "string") {
          return part.content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  if (typeof content?.text === "string") {
    return content.text;
  }

  return "";
}

function tryParseJson(candidate) {
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch (error) {
    return { ok: false, error };
  }
}

function stripJsonCodeFence(text) {
  return String(text)
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function repairJsonStringLocally(input) {
  const source = stripJsonCodeFence(String(input).trim())
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u00A0/g, " ");

  let result = "";
  let inString = false;
  let escaping = false;
  const stack = [];

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];

    if (inString) {
      if (escaping) {
        result += char;
        escaping = false;
        continue;
      }

      if (char === "\\") {
        result += char;
        escaping = true;
        continue;
      }

      if (char === "\r") {
        continue;
      }

      if (char === "\n") {
        result += "\\n";
        continue;
      }

      if (char === "\t") {
        result += "\\t";
        continue;
      }

      if (char === '"') {
        const next = nextSignificantChar(source, index + 1);
        if (next && ![",", "}", "]", ":"].includes(next)) {
          result += '\\"';
          continue;
        }

        inString = false;
        result += char;
        continue;
      }

      result += char;
      continue;
    }

    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }

    if (char === "{") {
      stack.push(char);
      result += char;
      continue;
    }

    if (char === "[") {
      stack.push(char);
      result += char;
      continue;
    }

    if (char === "}" || char === "]") {
      result = result.replace(/,\s*$/, "");
      const expected = char === "}" ? "{" : "[";

      while (stack.length && stack[stack.length - 1] !== expected) {
        const open = stack.pop();
        result = result.replace(/,\s*$/, "");
        result += open === "{" ? "}" : "]";
      }

      if (stack.length && stack[stack.length - 1] === expected) {
        stack.pop();
      }

      result += char;
      continue;
    }

    result += char;
  }

  if (inString) {
    result += '"';
  }

  result = result.replace(/,\s*([}\]])/g, "$1");

  while (stack.length) {
    const open = stack.pop();
    result = result.replace(/,\s*$/, "");
    result += open === "{" ? "}" : "]";
  }

  return result.trim();
}

function nextSignificantChar(text, startIndex) {
  for (let index = startIndex; index < text.length; index += 1) {
    const char = text[index];
    if (!/\s/.test(char)) {
      return char;
    }
  }

  return "";
}

async function repairJsonWithTextApi({ url, apiKey, model, brokenJson, parseError }) {
  const basePayload = {
    model,
    temperature: 0,
    messages: [
      {
        role: "system",
        content:
          "You repair malformed JSON returned by another model. Return strict JSON only, without explanation.",
      },
      {
        role: "user",
        content: [
          "Fix the malformed JSON below.",
          "Preserve the original structure and all recoverable content.",
          "Repair missing commas, broken escapes, stray quotes, code fences, trailing commas, and unclosed braces or brackets.",
          "If a field cannot be recovered safely, keep the key and use an empty string, empty array, or empty object.",
          `Original parser error: ${summarizeJsonParseError(parseError)}`,
          "",
          "Malformed JSON:",
          brokenJson,
        ].join("\n"),
      },
    ],
  };

  let json;

  try {
    json = await postChat(url, apiKey, {
      ...basePayload,
      response_format: { type: "json_object" },
    });
  } catch (error) {
    json = await postChat(url, apiKey, basePayload, error.message);
  }

  const content = readChatMessageText(json?.choices?.[0]?.message?.content);
  if (!content) {
    throw new Error("Empty JSON repair response");
  }

  return content;
}

function summarizeJsonParseError(error) {
  return cleanText(error?.message || "Invalid JSON").slice(0, 160);
}

function summarizePlannerError(error) {
  const message = cleanText(error?.message || "");

  if (!message) {
    return "上游模型返回异常。";
  }

  if (/JSON|Unexpected|Expected/i.test(message)) {
    return "上游模型返回了格式损坏的 JSON。";
  }

  if (/\b401\b|\b403\b|unauthorized|forbidden/i.test(message)) {
    return "Text API 鉴权失败。";
  }

  if (/\b429\b|rate limit|quota/i.test(message)) {
    return "Text API 限流或配额不足。";
  }

  if (/\b408\b|timeout|timed out/i.test(message)) {
    return "Text API 请求超时。";
  }

  if (/\b5\d\d\b|server error|bad gateway|gateway timeout/i.test(message)) {
    return "Text API 服务暂时不可用。";
  }

  return message.slice(0, 120);
}

function inferTitle(text) {
  const heading = String(text)
    .split(/\r?\n/)
    .map((line) => cleanHeadingText(line.replace(/^#+\s*/, "")))
    .find(Boolean);

  if (heading) {
    return heading.slice(0, 48);
  }

  const firstSentence = String(text)
    .replace(/\s+/g, " ")
    .split(/[.!?。！？]/)
    .map((item) => item.trim())
    .find(Boolean);

  return firstSentence ? firstSentence.slice(0, 42) : "项目概览";
}

function inferSubtitle(text, audience) {
  const compact = String(text).replace(/\s+/g, " ").trim();
  const snippet = compact.slice(0, 88);
  return audience ? `面向 ${audience} | ${snippet}` : snippet;
}

function inferSectionTitle(chunk, index) {
  const line = String(chunk)
    .split(/[.!?。！？\n]/)
    .map((item) => item.trim())
    .find(Boolean);

  return line ? line.slice(0, 36) : `核心主题 ${index}`;
}

function summarizeParagraph(text) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  return clean.slice(0, 96);
}

function extractBullets(text) {
  const parts = String(text)
    .split(/[.!?;:。！？；：\n]/)
    .map((item) => item.replace(/^[\-\d)\].、\s]+/, "").trim())
    .filter((item) => item.length > 5);

  return parts.slice(0, 4).map((item) => item.slice(0, 48));
}

function buildCoverBullets(sectionAnalysis, documentText) {
  const seed = normalizeList(
    [
      sectionAnalysis.summary,
      ...sectionAnalysis.sections.slice(0, 3).map((item) => item.heading),
    ],
    4,
  );

  if (seed.length) {
    return seed;
  }

  return extractBullets(documentText);
}

function buildImagePrompt({
  title,
  subtitle,
  bullets,
  visualDirection,
  designIntent,
  layoutLogic,
  textPlacement,
  designContext,
}) {
  const normalizedBullets = Array.isArray(bullets) ? bullets.filter(Boolean).slice(0, 4) : [];
  return [
    "请生成一张完整的演示页面图片，并直接把页面文字一起设计进去。",
    "提示词中固定按 16:9 比例理解页面构图。",
    "请按照完整幻灯片页面来组织画面，适合电脑屏幕和投影展示，不要做成方形海报，也不要做成竖版封面。",
    "必须输出无白边、无留边、整页铺满的 16:9 PPT 页面，不要在画面左右或上下留下白色边框。",
    "16:9 presentation slide prompt constraint, landscape, full-slide layout, edge-to-edge, full bleed, no white borders, no margins, not square, not poster.",
    `页面主标题：${title}。`,
    subtitle ? `页面副标题或补充说明：${subtitle}。` : "",
    normalizedBullets.length
      ? `需要在页面中展示的要点：${normalizedBullets.join("；")}。`
      : "",
    `整体风格：${visualDirection || "现代编辑感、高级、有氛围、适合演示汇报"}。`,
    designIntent ? `设计意图：${designIntent}。` : "",
    layoutLogic ? `排版逻辑：${layoutLogic}。` : "",
    textPlacement ? `主要文字落点：${textPlacement}。` : "",
    designContext?.loaded ? "请遵循项目本地 DESIGN.md 的视觉系统，包括配色、密度、字体气质和组件氛围。" : "",
    "构图要由页面逻辑驱动，而不是硬套固定模板。",
    "请把标题、副标题和要点直接设计成干净、可读的演示稿文字。",
    "不要添加水印、无关 logo 或随机额外 UI 文案。",
    "整体要像高完成度的正式演示页面，具有层次、焦点和画面深度。",
  ]
    .filter(Boolean)
    .join(" ");
}

function normalizePalette(input) {
  return {
    background: input.background || "#07111F",
    surface: input.surface || "#101B32",
    accent: input.accent || "#4CC9F0",
    accentSoft: input.accentSoft || "#9FE7D7",
    text: input.text || "#F7FAFF",
    muted: input.muted || "#A6B3CE",
  };
}

function paletteFromDirection(text) {
  const lower = String(text).toLowerCase();

  if (lower.includes("warm") || lower.includes("brand") || lower.includes("growth")) {
    return normalizePalette({
      background: "#1B1028",
      surface: "#24163A",
      accent: "#FF8F5C",
      accentSoft: "#FFD7A3",
      text: "#FFF7F2",
      muted: "#D2B9D8",
    });
  }

  if (lower.includes("tech") || lower.includes("ai") || lower.includes("digital")) {
    return normalizePalette({
      background: "#06141F",
      surface: "#0E2030",
      accent: "#56E0FF",
      accentSoft: "#8FF0D6",
      text: "#F2FBFF",
      muted: "#9DB5C8",
    });
  }

  return normalizePalette({});
}

function normalizeList(value, limit) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => cleanText(item))
    .filter(Boolean)
    .slice(0, limit);
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function cleanHeadingText(value) {
  return cleanText(String(value).replace(/^#+\s*/, "").replace(/\s+/g, " "))
    .replace(/[：:]+$/, "")
    .replace(/^[\-*•]+/, "")
    .trim();
}

function clampSlideCount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return DEFAULT_TARGET_SLIDES;
  }
  return Math.max(4, Math.min(10, Math.round(num)));
}

function truncateSource(text) {
  return String(text).slice(0, MAX_SOURCE_CHARS);
}

function looksLikeTitle(line) {
  const cleaned = cleanHeadingText(line);
  return (
    cleaned.length >= 4 &&
    cleaned.length <= 52 &&
    !/[.!?。！？]$/.test(cleaned) &&
    !/^[\-\d]/.test(cleaned)
  );
}

function looksLikeHeadingBody(line) {
  const cleaned = cleanHeadingText(line);
  return cleaned.length >= 2 && cleaned.length <= 48 && !/[.!?。！？]$/.test(cleaned);
}

function looksLikeStandaloneHeading(line, previous, next) {
  const cleaned = cleanHeadingText(line);
  if (!looksLikeHeadingBody(cleaned)) {
    return false;
  }

  if (previous && previous.length > cleaned.length * 1.6) {
    return false;
  }

  return Boolean(next) && next.length > cleaned.length;
}

function inferHeadingLevel(line) {
  const numbering = line.match(/^([0-9]+(?:\.[0-9]+){0,2})/);
  if (!numbering) {
    return 2;
  }
  return numbering[1].split(".").length + 1;
}

function normalizeHeadingKey(line) {
  return cleanHeadingText(line).toLowerCase();
}

function inferSemanticHeading(content, index) {
  const lower = String(content).toLowerCase();

  if (/(background|context|overview|现状|背景|介绍)/i.test(lower)) {
    return "Background";
  }
  if (/(problem|challenge|pain|问题|挑战|痛点)/i.test(lower)) {
    return "Problem";
  }
  if (/(solution|approach|strategy|方案|策略|方法)/i.test(lower)) {
    return "Solution";
  }
  if (/(process|workflow|implementation|流程|执行|落地)/i.test(lower)) {
    return "Process";
  }
  if (/(value|impact|benefit|价值|收益|效果)/i.test(lower)) {
    return "Value";
  }
  if (/(roadmap|next step|plan|milestone|计划|路线图|里程碑)/i.test(lower)) {
    return "Roadmap";
  }

  return `Section ${index + 1}`;
}

function suggestTextPlacement(index, section) {
  const lower = `${section.heading} ${section.summary}`.toLowerCase();

  if (/(conclusion|summary|next|roadmap|计划|路线图|总结|结论)/i.test(lower)) {
    return "底部横带";
  }

  if (/(workflow|process|architecture|流程|架构|实现)/i.test(lower)) {
    return index % 2 === 0 ? "右侧竖列" : "左侧竖列";
  }

  if (/(value|impact|benefit|价值|收益|效果)/i.test(lower)) {
    return "左下三分之一";
  }

  return index % 2 === 0 ? "左侧" : "右侧";
}

function inferNarrativeRole(section, index) {
  const lower = `${section.heading} ${section.summary}`.toLowerCase();

  if (/(problem|challenge|问题|挑战)/i.test(lower)) {
    return "问题";
  }
  if (/(solution|strategy|方案|策略|方法)/i.test(lower)) {
    return "方案";
  }
  if (/(workflow|process|流程|执行|实现)/i.test(lower)) {
    return "流程";
  }
  if (/(value|impact|benefit|价值|效果|收益)/i.test(lower)) {
    return "价值";
  }
  if (/(roadmap|next|plan|计划|路线图|下一步)/i.test(lower)) {
    return "总结";
  }
  return index === 0 ? "背景" : "内容页";
}

function inferDesignIntent(section, index) {
  const role = inferNarrativeRole(section, index);
  const map = {
    问题:
      "快速把问题张力和痛点感打出来，用明确焦点画面配合紧凑文字区，让观众一眼明白矛盾所在。",
    方案:
      "让页面呈现明确的回答感，用自信主视觉和清晰阅读路径承接标题到要点的信息流。",
    流程:
      "帮助观众顺序理解过程，但不要把页面做成僵硬的流程图模板。",
    价值:
      "让页面更有说服力和结果导向，用有感染力的画面配合精炼证据点。",
    总结:
      "营造面向下一步的收束感，用更平静克制的构图留出明确结论区域。",
    背景:
      "用画面先建立情境和氛围，同时保证文字信息容易扫读。",
    内容页:
      "在叙事清晰和视觉张力之间取得平衡，让页面像设计完成稿而不是模板拼装。",
  };
  return map[role] || map["内容页"];
}

function inferLayoutLogic(textPlacement, narrativeRole, summary) {
  return [
    "使用整页主视觉，而不是盒子式模板拼接。",
    `主要可编辑文字放在${textPlacement}。`,
    "让视觉主体避开文字安全区，保证文字可读性。",
    narrativeRole ? `这一页承担的叙事角色是：${narrativeRole}。` : "",
    summary ? `整体构图要服务这条信息表达：${summary}。` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const COMMON_SECTION_HEADINGS = new Set([
  "background",
  "overview",
  "context",
  "problem",
  "challenge",
  "solution",
  "strategy",
  "approach",
  "process",
  "workflow",
  "implementation",
  "value",
  "impact",
  "benefit",
  "roadmap",
  "next step",
  "conclusion",
  "summary",
  "appendix",
  "背景",
  "现状",
  "问题",
  "挑战",
  "目标",
  "方案",
  "方法",
  "流程",
  "架构",
  "实现",
  "价值",
  "优势",
  "计划",
  "路线图",
  "总结",
  "结论",
  "下一步",
  "风险",
  "机会",
  "市场",
  "产品",
  "商业模式",
  "预算",
  "团队",
  "里程碑",
  "附录",
]);
