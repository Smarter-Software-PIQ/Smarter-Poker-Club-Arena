# 2026-12-27 — Micro Tasks player UI uses the offer-intelligence APIs

Kings Club Micro Tasks now tell World Hub when a partner task card is on screen, and a player who was just paid can answer with Thumbs Up or Thumbs Down as well as the existing stars.

- A shown partner card posts `{ event: "view" }` once per offer per session. The featured Player Survey is not viewed this way, because that card was not tracked before.
- Start stays on the existing activity body. Click is unchanged.
- After a completion credit toast, Thumbs Up and Thumbs Down post `{ thumb: "up" | "down" }` to `/api/offerwall/rate`. Stars still post `{ rating }`.
- Only a player who opened or finished the task may rate.
- The feed may carry `qualityScore`, `funnel`, `thumbsUp` and `thumbsDown`. Those values are stored when sent. Highest Pay still sorts by advertised Diamonds. The default list keeps the server's order.
- A rejected listing is still dropped before it can be shown.

World Hub's live activity route on 2026-12-27 still records an unknown event as a start, and `/rate` still accepts only 1-5 stars. Live proof of views and thumbs waits on World Hub publishing the contract. The client already speaks that contract and does not invent a second API.
