# Pending Claims list rebuilt in #SmarterDesign

Owner approved the before and after screenshots on December 31, 2026 (19:28 Chicago).

`src/components/wallet/OwnerWalletClaims.tsx` now draws each claim as a thin chrome row: who and which wallet, a
status pill, Requested / Collected / Outstanding readouts, and the release key at the end. Styles live in
`OwnerWalletClaims.module.css`. No behaviour, RPC or text of a money action changed.

Known and accepted as shown: a gap between the readouts and the release key on wide screens, and a three-line row
header at 375px.
