# tests/a-hand-audit-finds-its-question-by-index.pg.law.test.ts

Guards `training_question_cache_solver_node_idx`, so each solver lookup of a World Hub hand audit reads the index on street, hero position and hero hand, and never the whole question cache.
