# The union owner leaves with the union

A union's owner is a member of every club in the union, and only because the club is in the union. If a club leaves the union, the membership the union made for him now ends with it, so he is never left inside a standalone club. It is kept when he owns or runs the club, joined it himself before the union, holds anything there, or is playing there. He can join again like any player.

Nothing else can add anybody to a club: the database accepts a membership only from the player's own join, from creating a club, or from this union rule.

Migration `20270101000641`. Proof: `tests/unit/theUnionOwnerLeavesWithTheUnion.pg.test.ts`.
