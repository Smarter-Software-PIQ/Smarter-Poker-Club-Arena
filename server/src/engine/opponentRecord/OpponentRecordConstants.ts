/**
 * THE ONE OPPONENT RECORD's population constants (opponentRecordIsOnePerPlayer). Fitted on PEOPLE ONLY on a window
 * before any grade window by scripts/opponent-record-fit.ts and checked in as OpponentRecordConstants.json; the
 * version names the fit. Until the fit is checked in, the version is 'unfitted' and the law
 * anOpponentIsReadFromHisOneRecord refuses an ON grade (no decision may read unfitted constants).
 */
import type { RecordReadConstants } from './OpponentRecordRead.js';
import fitted from './OpponentRecordConstants.json' with { type: 'json' };

export const OPPONENT_RECORD_CONSTANTS: RecordReadConstants = fitted as RecordReadConstants;
