# Wallet: Diamond Spins in #SmarterDesign, no duplicate totals

Owner, 2026-12-05: "the welcome spin inside the wallet, needs to look and feel
like the rest of the page instead of what is currently here. redesign this big
bulk button, and remove the duplicate diamond totals inside."

On the wallet only, the painted DiamondsToChipsButton plate (which printed the
diamond balance twice, right under the Diamonds tile) is replaced by
`src/components/wallet/WalletDiamondSpins.tsx`: an `arena-case` with an
`arena-section-title` (Welcome Spin Ready / Diamond Spins), one line, and one
lit key (Spin Now / Open Diamond Spins) to `/clubs/<club>/wheel`. It appears
under the same rule as the painted door (`canEnterDiamondGames`). The lobby,
buy-in, rebuy, add-on and sign-up doors are unchanged.

Pinned by `tests/the-wallet-diamond-spins-are-smarterdesign.test.ts`.
