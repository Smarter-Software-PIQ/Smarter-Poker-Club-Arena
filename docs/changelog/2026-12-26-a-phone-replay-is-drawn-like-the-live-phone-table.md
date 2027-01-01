# A phone replay is drawn like the live phone table

A replay that recorded its table's layout was already laid out at the recorded size and scaled to the phone as one
picture. A replay with no recording was drawn at the phone's own width. Its pot, button, chips and captions stop
shrinking at a minimum size and the table does not, so on a 375px phone the pot covered the top seats' bets and the
button covered a name; at 320px both at once.

`phoneReplayGeometry` gives such a replay the live phone table's layout (600px wide, a 528px table), as tall as the
stage has room for, and it goes down the same path as a recorded one. Desktop, tablets and recorded replays are
unchanged. The exception the replay browser case carried for this is gone, and it now runs at 320px too.
