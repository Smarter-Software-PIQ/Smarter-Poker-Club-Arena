# tests/micro-tasks-use-the-store-safe-apis.law.test.ts

Native Club Arena sends `X-Smarter-Native-App: 1` on every `/api/offerwall/*` request and never asks for the full feed with a query. Store-safe mode hides game-install, CPI and app-install offers while surveys and the 1,000 Diamond Player Survey stay. Partner offers wait for Diamonds terms from `/api/offerwall/earn-consent`; survey matching is a separate opt-in, default off; launch and start handle 403 `store_safe_blocked`. Data Export and Close Account stay on the existing Settings path.
