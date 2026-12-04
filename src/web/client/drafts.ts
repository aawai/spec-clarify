const DRAFT_PREFIX = "spec-clarify:draft:";
const DRAFT_REPLY_PREFIX = "spec-clarify:draft-reply:";

export interface DraftReply {
  id: string;
  label: string;
  snippet: string;
}

export function scopedDraftKey(doc: Document, key: string): string {
  const userId = doc.body?.dataset.userId;
  return userId ? `u${userId}:${key}` : key;
}

export function readDraft(win: Window | null, key: string): string {
  try {
    return win?.sessionStorage?.getItem(`${DRAFT_PREFIX}${key}`) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(win: Window | null, key: string, value: string): void {
  try {
    const storage = win?.sessionStorage;
    if (!storage) return;
    if (value) storage.setItem(`${DRAFT_PREFIX}${key}`, value);
    else {
      storage.removeItem(`${DRAFT_PREFIX}${key}`);
      storage.removeItem(`${DRAFT_REPLY_PREFIX}${key}`);
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function readDraftReply(win: Window | null, key: string): DraftReply | undefined {
  try {
    const raw = win?.sessionStorage?.getItem(`${DRAFT_REPLY_PREFIX}${key}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<DraftReply>;
    if (typeof parsed.id === "string" && parsed.id) {
      return {
        id: parsed.id,
        label: typeof parsed.label === "string" ? parsed.label : `#${parsed.id}`,
        snippet: typeof parsed.snippet === "string" ? parsed.snippet : "",
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function writeDraftReply(
  win: Window | null,
  key: string,
  reply: DraftReply | undefined,
): void {
  try {
    const storage = win?.sessionStorage;
    if (!storage) return;
    if (reply?.id) storage.setItem(`${DRAFT_REPLY_PREFIX}${key}`, JSON.stringify(reply));
    else storage.removeItem(`${DRAFT_REPLY_PREFIX}${key}`);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

/** Returns the set of item IDs that currently have a non-empty local draft for the signed-in user. */
export function listDraftItemIds(win: Window | null, doc: Document): Set<string> {
  const ids = new Set<string>();
  try {
    const storage = win?.sessionStorage;
    if (!storage) return ids;
    const userId = doc.body?.dataset.userId;
    const userPrefix = userId ? `${DRAFT_PREFIX}u${userId}:` : DRAFT_PREFIX;
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k?.startsWith(userPrefix)) continue;
      if (!storage.getItem(k)?.trim()) continue;
      const rest = k.slice(userPrefix.length);
      // Keys follow `clarify:<itemId>` or `comment:<itemId>` or `comment:<itemId>:<path>:<line>`.
      const match = /^(?:clarify|comment):([^:]+)/.exec(rest);
      if (match?.[1]) ids.add(match[1]);
    }
  } catch {
    // Ignore storage access errors.
  }
  return ids;
}

export function clearAllDrafts(win: Window | null): void {
  try {
    const storage = win?.sessionStorage;
    if (!storage) return;
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(DRAFT_PREFIX) || k?.startsWith(DRAFT_REPLY_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) storage.removeItem(k);
  } catch {
    // Ignore storage access errors.
  }
}
