# tests/a-private-posts-attachments-follow-the-post.law.test.ts

A post's media, comments and likes are readable only by callers who can read the post (or their own rows), unposted media only by its uploader, and story views only by the viewer and the story's author; no later migration may give social_media, social_post_comments, social_likes or social_story_views a plain-true read policy (native proof: tests/sql/post-owned-social-rows-2026-12-11/run.sh).
