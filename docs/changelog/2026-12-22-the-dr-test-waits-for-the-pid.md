# The DR SIGTERM Test Waits For The Pid To Be Written

`tests/unit/drScriptsHardening.test.ts` read a stub's pid file as soon as the
file existed. `echo $$ > file` creates the file before writing the number, so
under load the test read an empty file, asked whether process 0 was alive (it
always is) and failed. That stopped the client publish for `3a383c167b`, a
change that touched none of this. The three SIGTERM tests now wait for the
number itself. The scripts under test were correct.
