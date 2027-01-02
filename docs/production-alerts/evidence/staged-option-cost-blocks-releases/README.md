# staged-option-cost-blocks-releases

## Hosted readings of `[tail holdemMultiwayOpeningValueBetIsPriced]`, Engine release prequalification on main

| run         | main      | tail     | max  | verdict |
| ----------- | --------- | -------- | ---- | ------- |
| 52887749123 | 49983286a | **2.01** | -    | failed  |
| 52939309408 | 5284ef667 | **2.02** | 2.21 | failed  |
| 52938206169 | 177b2c800 | 1.64     | 1.67 | passed  |
| 52938195579 | 69c8cffe3 | 1.73     | 1.75 | passed  |
| 52931585623 | 237b659a4 | 1.77     | 1.83 | passed  |
| 52930945708 | a1af422ad | 1.70     | 1.70 | passed  |
| 52929538376 | ecd53009e | 1.68     | 1.68 | passed  |
| 52928181638 | 6b462215c | 1.72     | 1.74 | passed  |
| 52927519256 | f88e578b4 | 1.82     | 1.85 | passed  |
| 52927096339 | 91c7a5436 | 1.73     | 1.72 | passed  |

## Same machine (cloud container), the law's own meter and 297 nodes

| code   | first measurement | second measurement |
| ------ | ----------------- | ------------------ |
| before | tail 1.629        | tail 1.631         |
| after  | tail 1.437        | tail 1.518         |

## Answers unchanged

- 600 random spots (two to six opponents, turn and river, random bands and lines): `JSON.stringify` of the old and the
  new result equal on all 600, 2,400 bets. The old file was a temporary copy and is not committed.
- The digest in the law was printed by the old code and matches the new code.
- The law's count test fails on the old code: 20,460 scorer calls where 18,648 are allowed (two opponents).
