/** The training levels, apart from the service that runs them: useArenaStore is in the first download. */
import type { TrainingLevel } from '@/types/club.types';

export const MASTERY_THRESHOLD = 0.85;
export const MIN_QUESTIONS = 20;

// Training level configurations
export const LEVELS: TrainingLevel[] = [
  {
    level: 1,
    name: 'Foundations',
    description: 'Basic Pre-Flop Scenarios',
    timer_seconds: 30,
    difficulty: 'easy',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 2,
    name: 'Position Play',
    description: 'Positional Awareness',
    timer_seconds: 28,
    difficulty: 'easy',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 3,
    name: 'Bet Sizing',
    description: 'Optimal Bet Sizes',
    timer_seconds: 25,
    difficulty: 'medium',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 4,
    name: 'C-Bet Strategy',
    description: 'Continuation Betting',
    timer_seconds: 22,
    difficulty: 'medium',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 5,
    name: 'Turn Decisions',
    description: 'Complex Turn Strategy',
    timer_seconds: 20,
    difficulty: 'medium',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 6,
    name: 'River Play',
    description: 'River Value & Bluffs',
    timer_seconds: 18,
    difficulty: 'hard',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 7,
    name: '3-Bet Pots',
    description: 'Navigating 3-Bet Pots',
    timer_seconds: 15,
    difficulty: 'hard',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 8,
    name: 'Multi-Way Pots',
    description: 'Multi-Way Dynamics',
    timer_seconds: 12,
    difficulty: 'expert',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 9,
    name: 'MTT Strategy',
    description: 'Tournament ICM',
    timer_seconds: 10,
    difficulty: 'expert',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
  {
    level: 10,
    name: 'Elite GTO',
    description: 'Solver-Level Play',
    timer_seconds: 8,
    difficulty: 'master',
    min_questions: 20,
    mastery_threshold: 0.85,
  },
];

// Stage A merge queue rehearsal marker: exists only on the temporary branch merge-queue-rehearsal.
