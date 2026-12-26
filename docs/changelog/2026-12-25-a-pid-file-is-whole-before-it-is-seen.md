# A pid file is whole before it is seen

The push helper's stop cases wait for `worker.pid` to exist and then read the
number in it. The fixture wrote it with `echo $w > worker.pid`, and a shell
creates the file before it writes to it. A read in that gap got an empty string,
the case read "the worker is not running", and a correct pull request (#14453,
CI run 51842810787) went red on one shard, which cancelled three others.

The fixture now writes the number beside the file and renames it into place, so
a file that exists always holds its number.
