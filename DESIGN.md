# DESIGN.md

## Visual Theme & Atmosphere

- Product category: AI presentation studio for turning source documents into presentation-ready decks.
- Core mood: premium, editorial, cinematic, technical, calm confidence.
- Design philosophy: every page should feel art-directed, not template-driven. The interface should suggest that the system reasons about structure first and visuals second.
- Visual density: medium. Spacious hero, tighter editing surfaces, strong contrast between storytelling zones and utility zones.
- Brand impression: high-trust AI tooling for serious product, strategy, and investor presentations.

## Color Palette & Roles

- `bg-primary`: `#07111F` - main page background.
- `bg-secondary`: `#0E1A31` - elevated surfaces and deep panels.
- `surface-glass`: `rgba(13, 22, 41, 0.82)` - blurred floating cards.
- `surface-strong`: `rgba(18, 30, 55, 0.95)` - denser panels and work areas.
- `text-primary`: `#F6FBFF` - primary copy.
- `text-secondary`: `#9FB1C7` - secondary copy and helper text.
- `accent-primary`: `#69E0FF` - active highlights and key emphasis.
- `accent-secondary`: `#82F2D7` - supportive glow and premium chip accents.
- `accent-danger`: `#FF8578` - errors and destructive states.
- `line-soft`: `rgba(255, 255, 255, 0.12)` - borders and separators.

## Typography Rules

- Display font feeling: geometric, modern, assertive, compact vertical rhythm.
- Body font feeling: clean, readable, neutral, efficient.
- Heading behavior: large, high-contrast, visually decisive, often spanning 2-4 lines in hero contexts.
- Body behavior: shorter paragraphs, crisp interface copy, avoid academic blocks of text.
- Labels and eyebrow text: uppercase, high letter-spacing, thin but high-contrast.

## Component Stylings

- Hero cards: image-led or atmospheric background with dark readability overlays.
- Panels: glassmorphism only in moderation; avoid generic frosted-window look.
- Buttons: pill shape, compact, slightly glossy. Primary buttons should feel luminous rather than playful.
- Inputs: dark surfaces, soft borders, no flat gray enterprise styling.
- Preview cards: should feel like mini artboards, not admin widgets.

## Layout Principles

- The interface should be split into two modes:
  - narrative surfaces: hero, slide previews, visual cards
  - control surfaces: forms, runtime config, export actions
- Use large asymmetric compositions in the hero area.
- Maintain obvious scan order: hero -> input -> runtime config -> slide editing.
- Prefer strong whitespace and grouped clusters over many equal-weight boxes.

## Depth & Elevation

- Background should feel layered with subtle radial energy, not flat.
- Cards should separate via shadow and value contrast, not by thick borders alone.
- Use light bloom around accent zones sparingly for a premium AI-tool feeling.

## Do's and Don'ts

### Do

- Make the product feel like a design tool for strategic decks.
- Keep a cinematic, dark, editorial visual system.
- Use bold hero visuals and protected text-safe zones.
- Let the slide editing area feel practical without killing the overall mood.

### Don't

- Don't use generic dashboard blue gradients everywhere.
- Don't make every card equal visual weight.
- Don't use rigid boxed templates as the visual language.
- Don't let the UI drift into consumer-app friendliness or toy-like motion.

## Responsive Behavior

- On mobile, stack hero panels vertically and keep the main message readable before controls.
- Preserve hierarchy when stacked: hero first, then input, then configuration, then slide editing.
- Avoid tiny side-by-side controls on narrow screens.

## Agent Prompt Guide

- When generating UI, prefer “premium AI presentation studio”, “editorial technology product”, “cinematic dark product interface”, and “design-driven, not template-driven”.
- When generating page visuals, keep text-safe regions explicit and preserve room for editable text overlays.
- When generating PPT visuals, emphasize art direction, depth, negative space, and confidence rather than illustration-heavy whimsy.
