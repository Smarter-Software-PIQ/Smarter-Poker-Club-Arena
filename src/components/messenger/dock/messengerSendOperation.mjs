// A send operation owns its immutable wire payload until an authoritative
// receipt arrives. Reloading never sends it; only an explicit retry does.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = 'sp-messenger-send-v1:';
const MAX_PENDING = 100;
const MAX_RECORD_BYTES = 32768;
const copy = value => JSON.parse(JSON.stringify(value));

export function createMessengerSendOperation({ actorId, conversationId, content, metadata = null,
    messageType = 'text', profile = null, requestId = globalThis.crypto.randomUUID(), createdAt = new Date().toISOString() }) {
    if (!UUID.test(requestId) || !UUID.test(actorId) || !UUID.test(conversationId)
        || typeof content !== 'string' || !content.trim() || content.length > MAX_RECORD_BYTES / 2) {
        throw new Error('Invalid Message Operation');
    }
    const payload = { requestId, conversationId, content, message_type: messageType, media_metadata: copy(metadata) };
    return { actorId, requestId, conversationId, createdAt, profile: copy(profile),
        body: JSON.stringify(payload), status: 'failed', receipt: null, inFlight: null };
}

// A readable API refusal is different from a lost receipt. Only a new
// decision by the sender can change destinations or replace the payload.
const refusalText = new Map([
    [400, 'Check the message before sending a new one.'],
    [403, 'You cannot send to this conversation.'],
    [404, 'Conversation unavailable. Check the current username before starting a new message.'],
    [409, 'This request was already used. Check the conversation before sending anything else.'],
    [413, 'Message too long. Shorten it to 2,000 characters.'],
]);

export function conversationRefusal(response, result) {
    return !response.ok && result?.success === false && [403, 404].includes(response.status)
        ? refusalText.get(response.status) : undefined;
}

const key = operation => `${PREFIX}${operation.actorId}:${operation.requestId}`;
export function saveMessengerSendOperation(storage, operation) {
    const { actorId, requestId, conversationId, createdAt, profile, body } = operation;
    const record = JSON.stringify({ actorId, requestId, conversationId, createdAt, profile, body, refusal: operation.refusal, alreadyWelcomed: operation.alreadyWelcomed });
    if (record.length > MAX_RECORD_BYTES) throw new Error('Message Retry Record Is Too Large');
    const existing = storage.getItem(key(operation));
    if (existing && !operation.refusal) {
        // Another tab may have learned the destination disappeared since
        // this tab restored its copy. Never overwrite that decision.
        const prior = JSON.parse(existing);
        if (prior.actorId !== actorId || prior.requestId !== requestId ||
            prior.conversationId !== conversationId || prior.body !== body) throw new Error('Message Request Conflict');
        if (refusalText.has(prior.refusal)) {
            operation.refusal = prior.refusal;
            operation.alreadyWelcomed = prior.alreadyWelcomed === true;
            return;
        }
    }
    if (!existing) {
        let pending = 0;
        for (let index = 0; index < storage.length; index++) {
            if (storage.key(index)?.startsWith(`${PREFIX}${actorId}:`)) pending++;
        }
        // Never discard an unresolved operation to make space for a new send.
        if (pending >= MAX_PENDING) throw new Error('Resolve Pending Messages Before Sending More');
    }
    storage.setItem(key(operation), record);
}
function notifyPendingSends() {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('messenger-pending-changed'));
}
export function forgetMessengerSendOperation(storage, operation) {
    storage.removeItem(key(operation));
    notifyPendingSends();
}
export function restoreMessengerSendOperations(storage, actorId) {
    const operations = [];
    const prefix = `${PREFIX}${actorId}:`;
    for (let index = 0; index < storage.length; index++) {
        const name = storage.key(index);
        if (!name?.startsWith(prefix)) continue;
        try {
            const record = storage.getItem(name);
            if (!record || record.length > MAX_RECORD_BYTES) continue;
            const value = JSON.parse(record);
            const payload = JSON.parse(value.body);
            if (value.actorId !== actorId || value.requestId !== payload.requestId || !UUID.test(value.requestId)
                || !UUID.test(value.actorId) || !UUID.test(value.conversationId)
                || value.conversationId !== payload.conversationId || typeof payload.content !== 'string'
                || !payload.content.trim() || payload.content.length > MAX_RECORD_BYTES / 2
                || !Number.isFinite(Date.parse(value.createdAt))
                || !['text', 'shared_post', 'gif', 'image', 'system'].includes(payload.message_type)
                || name !== key(value)) continue;
            operations.push({ ...value, refusal: refusalText.has(value.refusal) ? value.refusal : undefined, status: 'failed', receipt: null, inFlight: null });
        } catch { /* A corrupt pending record cannot become a new send. */ }
    }
    return operations;
}

export function messengerOperationMessage(operation) {
    const payload = JSON.parse(operation.body);
    return { id: `temp-${operation.requestId}`, request_id: operation.requestId, conversation_id: operation.conversationId,
        sender_id: operation.actorId, content: payload.content, message_type: payload.message_type,
        media_metadata: payload.media_metadata, profiles: operation.profile, created_at: operation.createdAt,
        status: operation.status, sendProblem: operation.status !== 'failed' ? undefined
            : operation.refusal === 409 && operation.alreadyWelcomed === true
                ? 'This player has already been welcomed.' : refusalText.get(operation.refusal) };
}

export function sameMessengerOperation(message, operation) {
    return message?.request_id === operation.requestId && message.sender_id === operation.actorId
        && message.conversation_id === operation.conversationId;
}

export function reconcileMessengerMessage(messages, incoming) {
    const matching = message => message?.id === incoming.id || (incoming.request_id && message?.request_id === incoming.request_id
        && message.sender_id === incoming.sender_id && message.conversation_id === incoming.conversation_id);
    const previous = messages.find(matching);
    if (previous && !String(previous.id).startsWith('temp-') && String(incoming.id).startsWith('temp-')) {
        return reconcileMessengerMessage(messages, { ...incoming, ...previous });
    }
    const merged = { ...previous, ...incoming, profiles: incoming.profiles || previous?.profiles || null };
    // A delayed acknowledgment must not move an already delivered/read row back.
    if (incoming.status === 'sent' && ['read', 'delivered'].includes(previous?.status)) merged.status = previous.status;
    let inserted = false;
    const rows = messages.flatMap(message => {
        if (!matching(message)) return [message];
        if (inserted) return [];
        inserted = true;
        return [merged];
    });
    return inserted ? rows : [...rows, merged];
}

export function mergeMessengerPendingMessages(messages, operations, actorId, conversationId) {
    let rows = messages;
    for (const operation of operations) {
        if (operation.actorId !== actorId || operation.conversationId !== conversationId || operation.receipt) continue;
        if (rows.some(message => sameMessengerOperation(message, operation) && !String(message.id).startsWith('temp-'))) continue;
        rows = reconcileMessengerMessage(rows, messengerOperationMessage(operation));
    }
    return rows;
}

export function acknowledgeMessengerSend(operation, message, storage) {
    if (!sameMessengerOperation(message, operation) || !UUID.test(message.id)) return false;
    operation.receipt = { ...message, status: 'sent' };
    operation.status = 'sent';
    // Storage cleanup failure cannot turn a durable send into a failed send.
    try { forgetMessengerSendOperation(storage, operation); } catch { /* Replay remains idempotent. */ }
    return true;
}

export function messengerSendFailureText(failure) {
    const name = String(failure?.name || '');
    const text = String(failure?.message || '');
    if (name === 'TimeoutError' || name === 'AbortError' || /timed out|aborted/i.test(text)) return 'Messages Are Taking Too Long. Try Again';
    if (!text || /failed to fetch|load failed|networkerror|network request failed/i.test(text)) return 'Messages Are Unavailable. Check Your Connection';
    return text;
}

// The draft's new revision when the server cleared it with this send; read
// once. Never stored: a restored or retried operation carries none.
export function takeClearedDraftRevision(operation) {
    const revision = operation.clearedDraftRevision;
    operation.clearedDraftRevision = null;
    return Number.isSafeInteger(revision) && revision >= 0 ? revision : null;
}

// `draftRevision` asks the server to clear the sender's draft with this send
// if the draft is still at that revision. It travels with this attempt only
// and is not part of the stored payload, so a later retry cannot clear a
// newer draft.
export function performMessengerSend(operation, { storage, currentActor, send, changed, draftRevision = null }) {
    if (operation.inFlight) return operation.inFlight;
    if (operation.receipt) return Promise.resolve(operation.receipt);
    if (operation.refusal || currentActor() !== operation.actorId) return Promise.resolve(null);
    // Persist before any network action. If persistence is unavailable, no send
    // is attempted because a timeout could otherwise lose its retry identity.
    saveMessengerSendOperation(storage, operation);
    if (operation.refusal) {
        operation.status = 'failed';
        changed(operation);
        return Promise.resolve(null);
    }
    operation.status = 'sending';
    changed(operation);
    const task = (async () => {
        try {
            await Promise.resolve();
            if (currentActor() !== operation.actorId) throw new Error('Account Changed. Reopen The Original Account To Retry.');
            const response = await send(Number.isSafeInteger(draftRevision) && draftRevision >= 0
                ? JSON.stringify({ ...JSON.parse(operation.body), expectedDraftRevision: draftRevision }) : operation.body);
            const result = await response.json();
            if (!operation.receipt && !response.ok && result?.success === false && refusalText.has(response.status)) {
                operation.refusal = response.status;
                if (response.status === 409 && result.code === 'already_welcomed') operation.alreadyWelcomed = true;
                // The original record is already durable even if updating the
                // reason hits a storage limit. Never remove or redirect it.
                try { saveMessengerSendOperation(storage, operation); } catch { /* Keep the original. */ }
                throw new Error(refusalText.get(response.status));
            }
            if (!response.ok || result.success !== true || !UUID.test(result.msgId || '')
                || result.requestId !== operation.requestId) throw new Error(result.error || 'Message Was Not Confirmed');
            operation.clearedDraftRevision = result.replayed === true ? null : result.draftRevision;
            acknowledgeMessengerSend(operation, { ...messengerOperationMessage(operation), id: result.msgId,
                content: result.content ?? JSON.parse(operation.body).content, status: 'sent' }, storage);
        } catch (error) {
            // Realtime may have already supplied the durable row even when the
            // HTTP response was lost. Never replace that receipt with failure.
            if (!operation.receipt) { operation.status = 'failed'; operation.error = messengerSendFailureText(error); }
        } finally {
            operation.inFlight = null;
            changed(operation);
            if (!operation.receipt) notifyPendingSends();
        }
        return operation.receipt;
    })();
    operation.inFlight = task;
    return task;
}
