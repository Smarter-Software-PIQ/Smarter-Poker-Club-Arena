# tests/hero-cards-wait-for-the-deal.law.test.ts

Dan 2026-12-23 (reversing 2026-12-21): on Classic/MTT/Cash tables the hero's cards, tab pill, and hand strength label show right away without waiting for the deal animation to complete (Lightning keeps its own `lightningDealPending` gate), while dealt cards remain ghostly in both CSS and WebGL renderers.
