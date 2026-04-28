import { buildDeckPlan } from "../src/lib/planner.mjs";

const sample = `
# Auto PPT Studio

## Background
Teams often have long documents but still need a polished presentation quickly.

## Problem
Traditional deck creation is slow. The structure is inconsistent, and the first slide rarely sets a strong visual tone.

## Solution
Extract the text first, identify source sections, then use Qwen to group them into presentation-ready chapters and slides.

## Workflow
Users upload a document, review the detected chapters, refine the cover slide style, and regenerate page visuals as needed.

## Value
This saves time, improves consistency, and keeps the final deck editable instead of turning it into screenshots.

## Next Step
Add richer templates, chart slides, and project history.
`.trim();

const plan = await buildDeckPlan({
  documentText: sample,
  audience: "Product leaders",
  visualDirection: "Modern editorial technology deck",
  targetSlideCount: 6,
  runtimeConfig: {},
});

console.log(
  JSON.stringify(
    {
      title: plan.title,
      plannerNotes: plan.plannerNotes,
      sourceSections: plan.sourceSections.map((item) => item.heading),
      slideTitles: plan.slides.map((item) => item.title),
      roles: plan.slides.map((item) => item.narrativeRole),
      textPlacements: plan.slides.map((item) => item.textPlacement),
    },
    null,
    2,
  ),
);
