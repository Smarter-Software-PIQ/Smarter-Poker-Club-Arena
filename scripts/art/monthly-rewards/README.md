# Monthly Reward Art

Draws the twelve monthly sets (badge, pin, frame, card back). Every shape is original and
drawn in `art.py`; nothing is downloaded and no paid service is used.

    python3 -m venv v && v/bin/pip install numpy scipy pillow shapely
    v/bin/python render.py jan:badge jan:pin jan:frame jan:deck

Pictures land in `out/`. The flat card print is `/tmp/flat_m2701deck.png`: resize it to 600 by
920 on a 640 by 960 near-white card, then save 320 by 480 and lossless 160 by 240 WebP files under
`public/cards/backs/table/`. Frames must stay 287 by 305 with crownframe.webp's opening.

A new year needs new items, new rows in `smarter_private.reward_month_sets` and new entries in
`src/components/member-rewards/wornRewardState.ts` and `public/rewards/daily-v2/catalog.json`.
