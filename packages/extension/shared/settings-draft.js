export const CONNECTION_DRAFT_KEY = 'connectionDraft';
export const LAST_QUICK_SAVE_KEY = 'lastQuickSave';
export const CONNECTION_KEYS = ['serverUrl', 'token', 'spaceId', 'connectionRevision'];

export function spaceHeaders(connection) {
  return Number.isSafeInteger(connection.spaceId) && connection.spaceId > 0
    ? { 'x-space-id': String(connection.spaceId) } : {};
}

export function connectionDraft(serverUrl, token) {
  return {
    serverUrl: String(serverUrl || '').trim(),
    token: String(token || '').trim(),
  };
}

export async function persistConnectionDraft(storage, draft) {
  await storage.set({ [CONNECTION_DRAFT_KEY]: draft });
  return draft;
}

export function sameConnection(first, second) {
  return first.serverUrl === second.serverUrl && first.token === second.token &&
    (first.spaceId ?? null) === (second.spaceId ?? null) && first.connectionRevision === second.connectionRevision;
}

export async function activateConnection(storage, previous, connection, draft = null) {
  const { serverUrl, token, spaceId } = connection;
  const updated = { serverUrl, token, spaceId, [CONNECTION_DRAFT_KEY]: draft ?? null };
  if (!sameConnection(previous, { ...updated, connectionRevision: previous.connectionRevision })) {
    updated.connectionRevision = crypto.randomUUID();
    updated.lastFolderId = null;
    updated[LAST_QUICK_SAVE_KEY] = null;
  }
  await storage.set(updated);
  return { ...previous, ...updated };
}
