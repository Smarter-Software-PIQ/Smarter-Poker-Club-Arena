# 2026-12-22: the floating messenger sends and shows private photos and videos

## What a player saw

Every photo or video sent from Club Arena's floating messenger failed with "Upload Could Not Be Started". Photos, videos and voice notes sent from World Hub's messenger did not display in it.

## Cause

World Hub #3958 (`416a13975`, committed 2026-12-12 00:06 UTC) moved messenger attachments into the private `messenger_media` bucket and limited `/api/social/upload-url` to a list of folders. World Hub's own dock changed in the same commit. Club Arena's copy of the dock did not: it kept asking for `folder: 'messages'`, which is not on the list (400 "Upload Folder Not Allowed"), and kept putting a message's stored address straight into the picture, which a private bucket refuses. Nothing here compared the two, and the fixed error text hid the server's reason.

## Fix

- Sending asks for `bucket: 'messenger_media'` with the conversation, and the message stores the private address World Hub returns. Any other kind of address is refused, so a message never carries a public or signed one. The person now sees World Hub's own reason for a refusal, and how long to wait when it is asked too fast.
- Showing asks for a five-minute source with the reader's own session. Attachments sent before the change go through World Hub's participants-only `/api/messenger/attachment-url`. Outside pictures (GIFs) are used as they are. A reader who is refused sees "Attachment Unavailable" with a way to try again.
- A source that ended is replaced when it is needed (a picture that failed to load, opening the viewer, a video resumed), not on a timer. A video goes on from the same moment.
- A video upload has ten minutes, as in World Hub, instead of five.

## Request pace

A full page is 50 messages and up to 3 chats are expanded: 150 attachments. A source is asked for once its place is near the visible part of the chat, once for everyone who shows it.

- Current attachments are signed by Supabase Storage, not by a World Hub route, so no World Hub counter applies. The dock starts at most 150 a minute.
- Earlier attachments use a World Hub route capped at 120 a minute per session. The dock starts at most 60, half. All 150 scrolled past in one minute appear as 60, 60 and 30 over three minutes and are never refused.

## So it cannot drift again

`tests/dock-media-is-private.law.test.tsx` renders the real chat, sends and shows media over fakes, and pins the accepted request with the World Hub files it must match.

No other Club Arena code calls a World Hub upload route.
