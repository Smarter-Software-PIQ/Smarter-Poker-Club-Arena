# The engine image is emitted in batches of files

The engine image build held every source file in memory at once and was about 6 MiB under its 1,024 MiB ceiling, so any
engine change could have failed its build. It now emits the same project in batches (`server/scripts/emit-engine.mjs`)
and finishes in under 200 MiB, whatever the engine's size. The emitted JavaScript is byte for byte the same, so nothing
the engine does, how it starts or what memory it uses changes. The ceiling is not raised. The check now warns at 512 MiB,
with what to do, long before it refuses anybody.
