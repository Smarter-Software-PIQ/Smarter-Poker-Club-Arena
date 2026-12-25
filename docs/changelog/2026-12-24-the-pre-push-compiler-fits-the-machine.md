# The pre-push compiler fits the machine

The pre-push hook gave the server type check a 10 GB heap on every machine. A cloud agent's container has 8 GB, so the kernel killed the compiler and the hook reported that the server does not type-check. Any push from the cloud that touched `server/src` was refused, whatever it changed.

The heap is now the smaller of 10 GB and 82% of the machine's memory. The Mac and the hosted runners keep 10 GB. On the 8 GB container that is 6,578 MB; the same check passed there with 6,600 MB in 192 seconds. Law: `tests/the-pre-push-type-checks-carry-their-own-heap.law.test.ts`.
