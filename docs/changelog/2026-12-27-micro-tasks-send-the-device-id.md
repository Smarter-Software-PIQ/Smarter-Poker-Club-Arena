# 2026-12-27 — Micro Tasks send the first-party device id

World Hub now refuses a high-risk Micro Tasks start or launch with HTTP 403
and `code: micro_task_fraud_blocked`. Club Arena already showed a launch 403
in the server's words. The start POST did not: a fraud block became the
generic "could not be opened" line, and neither call named the device.

## Shipped

- `src/lib/earnDiamondsFeed.ts` creates a first-party id once in
  `localStorage` under `sp-mt-device` and sends it as `X-Sp-Device` on
  `POST /api/offerwall/activity` and `GET /api/offerwall/launch`.
- The same calls send `X-Sp-Webdriver: 1` when `navigator.webdriver` is true.
- A 403 with `micro_task_fraud_blocked` on the start POST is shown in the
  server's words, and the partner task is not opened or remembered as started.

## Deliberately not changed

- Payment rules stay $1 = 100 Diamonds, a single reward of 5000 or more holds
  7 days, and screen-out consolation stays 500 a day.
- Catalog screening, settlement and Diamond amounts are unchanged.
- No fake postbacks.
