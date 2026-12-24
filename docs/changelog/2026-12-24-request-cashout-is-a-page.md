# Request Cashout Is A Page

Request Cashout opened the old console popup over the redesigned Cashier. It is now a page in the Cashier's own #SmarterDesign layout.

**Root cause.** The Cashier was converted in stages (Actions forms on 12-11, the lobby designs on 12-20, the wallet dialogs on 12-21). Cashout was in none of them, and `tests/cashier-club-arena-console.law.test.ts` required it to stay on `SpadeConsole`.

**Fix.** The component renders in place of the Cashier's content, at `?view=cashout`, so Back and reload work. The rules, checks, wording and money path are unchanged. The old law now expects no console there, and `tests/request-cashout-is-a-page.law.test.ts` keeps the page a page.
