# The release a seal just replaced is kept for the rollback

On December 29 at 19:03Z the check that runs after an engine release asked for
an automatic rollback. Docker answered "No such image": the engine that had been
serving two minutes earlier was already deleted, so the rollback could not run.

The image clean-up runs right after a release is sealed. It kept the sealed,
running and leased images and the five newest builds. Builds now arrive all day,
and the five newest can all be candidates that never served.

The clean-up now reads the release audit and always keeps the release that the
last seal replaced. If that audit cannot be read, it removes nothing.
