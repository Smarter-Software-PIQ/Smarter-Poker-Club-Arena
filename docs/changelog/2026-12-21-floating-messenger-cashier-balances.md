# Floating Messenger balances after club Cashier actions

The club Cashier identified the operator on wallet updates. A chat with a player could keep showing the old amount until the operator returned to the window. The existing event now also identifies the club and the players whose chip sends or claims were confirmed. Ticket issues and fully queued claims leave the player list empty.

An open Kings Club chat checks the operator, club and player before requesting a fresh authorized balance. It never uses an event amount as the balance. Transfer instructions, permissions and receipts are unchanged.
