# 2026-12-30: A Pinned Image Keeps Its Packages

Lane: ci-and-agent-tooling. Incident: a-slow-mirror-failed-the-native-image.

## What Was Slow Or Wrong

The accounting proof "Native Leaderboard Metadata Batching" failed two pull requests in one evening on code that was fine. When it passed it took about two minutes, most of it one download.

## Why It Broke

The proof builds an image from one pinned base and downloads the same compiler packages from an Ubuntu mirror every time. That evening a mirror gave 7 MB in 150 seconds, twice in a row, and the build stops after two tries. Better mirror lists and retries (November 19 and later) made a failure rarer, but the download itself was never needed: a pinned base always wants the same packages.

## What Changed

The packages of one build are kept (`actions/cache`, keyed by the Dockerfile) and laid into the next. `scripts/ci/ubuntu-apt.sh` installs them without asking a mirror. The scheduled runs on main keep them for every pull request. A missing or damaged set asks the mirrors as before.

## What Stops It Coming Back

`tests/ubuntuAptMirror.test.ts` runs the installer with a good set, a bad set and none, and refuses a hosted build of this image that is not given the kept packages.
