# Evidence: the page check knows its player is playing (alert row 467219)

**The failed run:** Club Pages After Publish 53135410626, job 164541039114. The player's phone visit ended on `/table/fd0ba9d0-...` and `/table/0197e8d7-...`.

**Whose tables they were (production, read at about 12:25Z January 1):**

| table      | club             | game             | seated    | left      |
| ---------- | ---------------- | ---------------- | --------- | --------- |
| `fd0ba9d0` | Cert RH 65929844 | Cert RH Heads Up | 12:19:53Z | 12:20:12Z |
| `0197e8d7` | Cert RH 06015723 | Cert RH Heads Up | 12:20:27Z | 12:20:43Z |

Seat 1 at both was `0d479e9f-4f58-4b43-95e7-cabaeefd37fa`, the player the page check signs in as. Standalone Club Certification 53135652142 was running.

**The new question, asked of production for a visit that began at 12:16Z:** 4 games. The account holds no open seat now, so nothing left over can excuse a later fault.

**Tests:** `standaloneClubPages.test.ts` and `standaloneClubCertification.test.ts`, 91 passed. The new case cannot load on main, where the function does not exist.

**Not run here:** the page check itself. It needs the production service key.
