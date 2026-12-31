# tests/an-awarded-custom-avatar-is-saved-to-its-player.law.test.ts

Owner order, December 2, 2026: an awarded custom avatar saves itself as the player's Custom Avatar. The profile trigger writes the ownership row in the same transaction as the award, only in a service context, in the shape `AvatarService` reads back, and never rolls an appearance change back.
