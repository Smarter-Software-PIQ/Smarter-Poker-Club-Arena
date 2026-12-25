# tests/wave5d-malloc-arena-max.law.test.ts

Pins ENV MALLOC_ARENA_MAX=4 in server/Dockerfile and its explicit registration in both immutable OCI image ENV_NAMES allowlists (engine-image-archive.py and read-scoped-operator-image.py) to curb glibc per-thread native RSS fragmentation.
