import { createContinuityController, continuityWorkspaceKey } from './messengerContinuity.mjs';
import { DOCK_DRAFT_SAVE_DELAY_MS, DOCK_POSITION_SAVE_DELAY_MS, PEER_REREAD_DELAY_MS } from './continuityPacing.mjs';
import { classifySave, isDeferredSave } from './continuityDeferral.mjs';
import { createContinuityRelay } from './continuityRelay.mjs';
import { beginSentDraft, settleSentDraft } from './sentDraft.mjs';

// The "Conversation Sync Needs Attention" strip above a dock composer. Quiet:
// an automatic save the server asked to wait for (it is sent again here, see
// `request` below); anything while the draft differs in another window, which
// has its own strip with its own two buttons; and a draft or reading position
// that differs on another device, which Retry cannot settle (the next edit or
// scroll does). World Hub's rule is the same: MSGR-DOCK-SYNC-QUIET-1.
export const dockSyncNeedsAttention = (controller, conversationId) => !controller.state(conversationId).draft.conflict
    && [...controller.errors.values()].some(item => !isDeferredSave(item)
        && !(['draft', 'position'].includes(item.field) && controller.state(item.conversationId || conversationId)[item.field]?.conflict));

// One account/workspace owner survives native panel minimize/restore. The
// established controller then sees every newer edit before any delayed receipt.
//
// The owner also holds what belongs to that controller rather than to one
// open chat (2026-12-20, the same behaviour as World Hub's dock and full-page
// messenger):
//   - the relay: saves are announced with this controller's stamp and its own
//     announcements are ignored, so a chat never re-reads the conversation in
//     answer to its own save; a peer's saves are answered once per
//     conversation per PEER_REREAD_DELAY_MS;
//   - the pending saves: a draft is saved DOCK_DRAFT_SAVE_DELAY_MS after
//     typing pauses, the reading position only on flush (closing or
//     minimising the chat, hiding the tab, leaving the page);
//   - a refused automatic save: nothing is shown and it is sent again after
//     the server's wait, a bounded number of times.
export function createDockContinuityOwner({ getIdentity, notify, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id) }) {
    const controllers = new Map();
    const surfaces = new Map();
    let generation = 0;
    const schedule = (controller, conversationId, field, delayMs) => {
        const surface = surfaces.get(controller);
        if (!surface) return;
        const key = `${conversationId}:${field}`;
        clearTimer(surface.pending.get(key)?.timer);
        // `delayMs` null means "no timer": the save waits for the next flush.
        const timer = delayMs == null ? null : setTimer(() => { surface.pending.delete(key); void controller.write(conversationId, field); }, delayMs);
        surface.pending.set(key, { timer, conversationId, field });
    };
    const unschedule = (controller, conversationId, field) => {
        const pending = surfaces.get(controller)?.pending;
        const key = `${conversationId}:${field}`;
        if (!pending?.has(key)) return;
        clearTimer(pending.get(key).timer); pending.delete(key);
    };
    return {
        clear() {
            generation++;
            for (const surface of surfaces.values()) for (const waiting of surface.pending.values()) clearTimer(waiting.timer);
            surfaces.clear(); controllers.clear();
        },
        get(actorId, workspace, options) {
            const key = `${actorId}:${continuityWorkspaceKey(workspace)}`;
            if (!controllers.has(key)) {
                const epoch = generation;
                const { broadcast = () => {}, listen = () => () => {}, request, ...rest } = options;
                const surface = { pending: new Map(), deferrals: new Map(), sending: new Map(),
                    relay: createContinuityRelay({ actorId, workspace, broadcast, listen, rereadDelayMs: PEER_REREAD_DELAY_MS, setTimer, clearTimer }) };
                const controller = createContinuityController({ ...rest, actorId, workspace,
                    isCurrent: () => generation === epoch && getIdentity() === actorId,
                    changed: notify,
                    committed: (conversationId, receipt) => surface.relay.publish(conversationId, receipt),
                    request: async body => {
                        const result = await request(body);
                        const verdict = classifySave(surface.deferrals, body, result.status, result.body);
                        if (!verdict.deferred) return result;
                        if (generation === epoch) schedule(controller, body.conversationId, body.field, verdict.seconds * 1000);
                        return { ok: false, status: result.status, body: verdict.body };
                    },
                });
                controllers.set(key, controller);
                surfaces.set(controller, surface);
            }
            return controllers.get(key);
        },
        // An edit by the person in an open chat, and when it is saved.
        edit(controller, conversationId, field, value) {
            if (!controller.edit(conversationId, field, value)) return;
            // While a send that clears this draft is on its way, text typed
            // meanwhile waits for the send's answer (endSend below): a save
            // sent now would expect a revision the send is about to replace.
            const held = field === 'draft' && surfaces.get(controller)?.sending.get(conversationId) > 0;
            schedule(controller, conversationId, field, field !== 'draft' ? DOCK_POSITION_SAVE_DELAY_MS : held ? null : DOCK_DRAFT_SAVE_DELAY_MS);
        },
        // Leaving: every save still waiting for this conversation goes now.
        flush(controller, conversationId) {
            const pending = surfaces.get(controller)?.pending;
            if (!pending) return;
            for (const [key, waiting] of [...pending]) {
                if (waiting.conversationId !== conversationId) continue;
                clearTimer(waiting.timer); pending.delete(key);
                void controller.write(waiting.conversationId, waiting.field);
            }
        },
        // Saves made by the account's other surfaces (another tab, World
        // Hub's messenger) for one conversation.
        subscribe(controller, conversationId) {
            const surface = surfaces.get(controller);
            if (!surface) return () => {};
            return surface.relay.subscribe((changedId, receipt, eventWorkspace) => {
                if (changedId === conversationId) controller.acceptCommit(conversationId, receipt, eventWorkspace);
            });
        },
        needsAttention: dockSyncNeedsAttention,
        // A send clears its draft on the server (src/lib/messenger/sentDraft.mjs).
        // `captured` is the draft the message was written from. The pending
        // draft save is withdrawn while the send is on its way. A null ticket
        // means the draft is cleared the old way, with one save of its own.
        beginSend(controller, conversationId, captured) {
            const ticket = beginSentDraft(controller, conversationId, captured);
            const sending = surfaces.get(controller)?.sending;
            if (!ticket || !sending) return null;
            unschedule(controller, conversationId, 'draft');
            sending.set(conversationId, (sending.get(conversationId) || 0) + 1);
            return ticket;
        },
        // Call exactly once for every beginSend, whatever became of the send.
        endSend(controller, conversationId, ticket, captured, outcome) {
            if (ticket) {
                const sending = surfaces.get(controller)?.sending;
                if (sending) {
                    const left = (sending.get(conversationId) || 1) - 1;
                    if (left > 0) sending.set(conversationId, left); else sending.delete(conversationId);
                }
                if (settleSentDraft(controller, ticket, outcome) === 'save') schedule(controller, conversationId, 'draft', DOCK_DRAFT_SAVE_DELAY_MS);
                else unschedule(controller, conversationId, 'draft');
            } else if (outcome.sent && captured && controller.clearDraftIfUnchanged(conversationId, captured)) unschedule(controller, conversationId, 'draft');
        },
    };
}
