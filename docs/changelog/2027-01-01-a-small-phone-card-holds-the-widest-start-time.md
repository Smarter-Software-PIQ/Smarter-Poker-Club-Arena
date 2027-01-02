# A Small Phone's Tournament Card Holds The Widest Start Time

On a 320px phone, a card for tomorrow's event ("Starts Sat 12:21 AM") pushed its status button half a pixel off the card; a date ("Starts Mar 30 12:30 AM") pushed it 8px.

**Why.** The start time was added to the card that morning (#15661) and measured with the labels of that hour. The browser test draws an event one hour from now, so it only met a longer label when the test computer's day was about to change: every page change that ran between 5 and 6 PM Central failed, and nothing was wrong with any of them.

**What changed.** At 350px and narrower, the room comes from the air beside the emblem, around Entries and inside the button. No type is smaller, and wider phones are untouched. The test now measures the two widest labels on every run, at every width, whatever the hour.
