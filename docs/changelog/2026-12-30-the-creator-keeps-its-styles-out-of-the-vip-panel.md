# The avatar creator keeps its styles out of the shared Go VIP panel

Found on the live site right after #15306. In the avatar creator, the Go VIP
panel's last line of text touched its button, and the button was plain grey.

**Why:** the creator styles every `p` and `button` inside it. Those rules load
after the shared `MemberLock` panel's own and reach inside it, removing its
paragraph spacing and its button. #15306 was the first time the panel sat there.

**Fix:** the creator's `p` and `button` rules stop at the panel's edge
(`:where(:not(.member-lock *))`, which adds no weight, so nothing else in the
creator changes). Pinned in `tests/unit/AvatarExamples.test.tsx`.
