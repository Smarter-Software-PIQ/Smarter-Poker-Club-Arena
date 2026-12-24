# A Player Who Saw The $1 Offer Is Counted

The staff VIP funnel (World Hub `/horses?tab=vip-funnel`) could not say how many
of the players who saw the $1 first month paid it: the Sign Up For VIP row's
receipts carry a browser session and no player.

When the row shows the $1 offer to a signed-in player on the web, the client now
also sends `store_vip_offer_seen` to the World Hub's existing store funnel route,
with the sign-in. The server takes the player from the token, keeps one row per
player per Chicago day and stores nothing else about them. A signed-out visitor
and the native app send nothing. It is never awaited and cannot throw.

Needs the World Hub change on the same branch name (`agent/cw-vip/vip-funnel`);
until that is live the route answers 400 and nothing is kept. Pinned by
`tests/unit/vipOfferSeen.test.ts`.
