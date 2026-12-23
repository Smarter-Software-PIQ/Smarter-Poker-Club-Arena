# Cashier Wallet Dialogs

Player Wallet, Club Bank, Agent Wallet, Promo Wallet and Diamond Wallet share the Cashier's SmarterDesign dialog treatment. The case uses the same chrome rim, balance readouts, cobalt selection and ledger rows at phone and desktop widths. Club Bank keeps its identity across Send Out, Claim Back and Transaction Ledger. Recipient and funding cards fit their contents.

Diamond Wallet opens in the Cashier's dialog frame with its history filters and Send Diamonds and Buy Diamonds actions. Opening Send Diamonds moves focus to the transfer form and returning restores focus to the wallet action. Player Wallet uses the same portal as the other chip wallets so its close control and statement stay above navigation.

The existing balances, roles, transfer handlers and ledger data sources remain authoritative. Production Cashier verification opens the available wallet rows at phone and desktop widths, checks the chrome case and close target, and exercises the Diamond history filter and transfer sheet without submitting a transfer.
