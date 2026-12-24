# Confirm is in view the first time the Sign Up card opens

- A player opened Late Register on the Prime Time Free Buy (December 23, 8:43 PM Central) and saw no way to enter. He went back, opened it again, and the button was there.
- **Cause:** the whole card scrolled inside a box capped to the screen. Focus brought Confirm into view on open, then the artwork loaded and pushed the buttons below the box. The second open had the artwork cached. On the real component, none of Confirm was visible on the first open at 1366x625, 1536x730 and 1280x600.
- **Fix:** the head and the buttons hold still, and only the rows between them scroll. On a short screen the card also narrows.
- **Hardening:** `tests/e2e/css/signUpConfirmStaysInViewCases.ts` adds the artwork late, on six screen sizes, in CSS Beat before merge.
