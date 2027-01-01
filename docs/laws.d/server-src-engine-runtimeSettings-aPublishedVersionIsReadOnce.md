# server/src/engine/runtimeSettings/aPublishedVersionIsReadOnce.law.test.ts

The Horse decision options of a published settings version are read from its several hundred names once, for every decision of that version. The next version is read anew, and a snapshot that can still change is read every time.
