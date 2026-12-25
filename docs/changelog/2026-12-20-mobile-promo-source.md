# Cashier wallet selection and Promo Chip Rules

- In Cashier → Send Out, tap a wallet directly. A check marks the selected wallet and the total names it before confirmation. Unavailable balances and locked transfers have an explanation. Self-transfer and club permissions still apply.
- Opening the menu shows Promo Chip Rules under Wallet & Rewards when the current Player Wallet holds restricted promo chips or winnings. Agent and club balances do not qualify. The existing Wallet, Cashier and Promotion Rules links remain available.
- The old funding row depended on opening an invisible select. Changing its value in a test bypassed the tap entirely. Browser coverage now exercises the visible choice, and component tests check the selected source through submission and recovery. No settlement or authorization changes.
