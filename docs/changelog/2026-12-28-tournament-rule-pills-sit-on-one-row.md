# Tournament rule labels sit on one line, never stacked

2026-12-28. Client only. Carried from #12997 and widened. Dan, on the before and after picture: "YES THATS HOW IT SHOULD BE, ONE LINE,
NEVER STACKED".

The rule labels (Rebuy, Add-On, XMTT, BB Ante, No Chat and the rest) wrapped onto three lines on a phone on the tournament details
page, and could wrap on the lobby and satellite cards. Both now use one shared row, `OneLineLabels`. When there are too many for the
width, the type gets smaller, down to 11px, then the longest words get shorter: Bubble Protection becomes Bubble, Final Table Deal
becomes FT Deal, BB Ante becomes BBA, No Chat becomes NC, You Are In becomes In. The full words are kept as the label's title.
