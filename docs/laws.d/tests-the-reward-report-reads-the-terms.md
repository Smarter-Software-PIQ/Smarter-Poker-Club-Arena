# tests/the-reward-report-reads-the-terms.law.test.ts

The Reward Integrity report judges each mission, check-in and activity total by the versioned terms in force on the date it was earned (`smarter_private.daily_v1_reward_terms`, `smarter_private.diamond_activity_terms`). Fails when the report or the helpers it judges with hold a reward amount or a cap of their own again.
