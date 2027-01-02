# 2027-01-02: One friend search sends diamonds

Follow-up to "the wallet reads no friends until you type".

- The Diamond Wallet popup asked for a friend's account id. It now has the Wallet page's search: 2 letters or a player number, read only once something is typed. Opening it from the Cashier with a player already picked is unchanged.
- The search offered 158 deleted, banned or test accounts that every other list hides, because it read `profiles` directly. It reads `ca_listed_profiles` now. No diamonds could reach a deleted player: the transfer function already refuses them.
- After a completed send the popup clears the friend, so a second tap cannot repeat the gift.
- Both forms share `src/services/walletFriends.ts`.
