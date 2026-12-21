// The two pacers every open dock chat shares (the counters on World Hub are
// per session, not per conversation): re-reads of a conversation's messages
// that a realtime row or a return to the tab caused, and read receipts.
// Numbers and reasons: dockRequestPacing.mjs.
import { createRequestPacer } from '../../../lib/requestPacer.mjs';
import {
  DOCK_MESSAGE_READS_PER_MINUTE,
  DOCK_MESSAGE_REREAD_DELAY_MS,
  DOCK_MESSAGE_REREAD_LEAD_MS,
  DOCK_READ_SAVES_PER_MINUTE,
  DOCK_READ_SAVE_DELAY_MS,
} from './dockRequestPacing.mjs';

export const createDockMessageReads = (clock = {}) =>
  createRequestPacer({
    maxPerWindow: DOCK_MESSAGE_READS_PER_MINUTE,
    gapMs: DOCK_MESSAGE_REREAD_DELAY_MS,
    leadMs: DOCK_MESSAGE_REREAD_LEAD_MS,
    ...clock,
  });

export const createDockReadSaves = (clock = {}) =>
  createRequestPacer({
    maxPerWindow: DOCK_READ_SAVES_PER_MINUTE,
    gapMs: DOCK_READ_SAVE_DELAY_MS,
    ...clock,
  });

export const dockMessageReads = createDockMessageReads();
export const dockReadSaves = createDockReadSaves();
