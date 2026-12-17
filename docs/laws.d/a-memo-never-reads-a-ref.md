# tests/a-memo-never-reads-a-ref.law.test.ts

The client lint rule local/no-ref-current-in-memo stays on as an error: no useMemo reads a ref's .current while it computes and no hook dependency list holds ref.current, unless a `ref-read-in-memo: <reason>` marker says why (the Lightning deal gate defect, #13456 fixed by #13504).
