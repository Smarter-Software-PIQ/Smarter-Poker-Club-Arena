# A hand audit finds its solver question by index

World Hub's hand audit looked up each decision in `training_question_cache` by three keys no index covered, so each lookup read the whole table (1,057 ms on average over 3,673 calls). The three keys are now indexed. The results are the same.
