// Sending a message clears its draft as part of the send.
//
// Until 2026-12-20 every sent message was followed by a separate save to
// /api/messenger/continuity that emptied the draft: two requests for one
// action, and one more save against the autosave allowance (this dock sent
// two: the controller's clearing save and a second write on the next line).
// The send now carries the draft's revision as `expectedDraftRevision`; World
// Hub's `/api/messenger/send-message` clears the draft at that revision and
// answers with the new one as `draftRevision`, and the composer takes that
// answer without asking again.
//
// The server may be older than this client. A route that does not know
// `expectedDraftRevision` ignores it and answers without `draftRevision`;
// that, a replayed send, a draft changed on another device and a failed clear
// all arrive here as `clearedRevision: null`, and the draft is then cleared
// the old way, with exactly one save.
//
// Ported from World Hub's `src/lib/messenger/sentDraft.mjs`. The surface owns
// its timers: it cancels the pending draft save when a ticket is issued and
// schedules one when settleSentDraft answers 'save'.

const sameDraft = (draft, captured) => draft.edit === captured.edit && draft.text === captured.text
    && (draft.replyToId || null) === (captured.replyToId || null);

// Call when the send starts. `captured` is the draft the message was written
// from. Returns a ticket whose `revision` goes with the send, or null when
// the draft has to be cleared the old way: it has changed since it was
// captured, it is in conflict with another device, or a save of it is still
// on its way and the revision is therefore not settled.
//
// `clearNow` empties the composer at once, before the answer. The dock does
// not use it: its composer keeps the text until the message is confirmed.
export function beginSentDraft(controller, conversationId, captured, { clearNow = false } = {}) {
    const draft = controller.state(conversationId).draft;
    if (!captured || !sameDraft(draft, captured) || draft.conflict || controller.isSaving(conversationId, 'draft')
        || !Number.isSafeInteger(draft.revision) || draft.revision < 0) return null;
    const revision = draft.revision;
    if (clearNow && controller.edit(conversationId, 'draft', { text: '', replyToId: null }) === undefined) return null;
    return { conversationId, revision, clearNow, captured: controller.state(conversationId).draft };
}

// Call when the send has settled. `clearedRevision` is the revision the
// server answered with, or null when it cleared nothing (a replayed send, a
// draft changed on another device, a failed clear, an older server).
// Returns 'done' when the draft needs no request, or 'save' when the surface
// must save the draft as it now stands: text typed after pressing send, or
// the empty draft the server did not clear.
export function settleSentDraft(controller, ticket, { sent, clearedRevision = null }) {
    const { conversationId, captured, clearNow } = ticket;
    if (sent) {
        const adopted = clearedRevision == null ? null : controller.adoptClearedDraft(conversationId, captured, clearedRevision);
        if (adopted === 'cleared') return 'done';
        // The old way: one save that empties the draft, sent by the controller.
        if (adopted == null && !clearNow && controller.clearDraftIfUnchanged(conversationId, captured)) return 'done';
    }
    return controller.state(conversationId).draft.dirty ? 'save' : 'done';
}
