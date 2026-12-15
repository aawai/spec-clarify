interface AutocompleteUser {
  username: string;
  displayName: string;
}

interface AutocompleteItem {
  id: string;
  title: string;
  groupLabel?: string;
}

interface AutocompleteCandidate {
  id: string;
  primary: string;
  secondary?: string;
  insertText: string;
}

interface TriggerMatch {
  sigil: "@" | "#";
  query: string;
  startIndex: number;
  endIndex: number;
}

const TRIGGER_RE = /(?:^|[\s(（[【,，。:：;；])([@#])([\p{L}\p{N}._-]{0,32})$/u;
const MAX_RESULTS = 6;

export function detectComposerTrigger(value: string, cursor: number): TriggerMatch | undefined {
  const before = value.slice(0, cursor);
  const match = TRIGGER_RE.exec(before);
  if (!match) return undefined;
  const sigil = match[1] as "@" | "#";
  const query = match[2] ?? "";
  const tokenLength = 1 + query.length;
  return {
    sigil,
    query,
    startIndex: cursor - tokenLength,
    endIndex: cursor,
  };
}

export interface ComposerAutocomplete {
  invalidate(): void;
  dispose(): void;
}

export function initComposerAutocomplete(
  doc: Document,
  win: Window | null,
  signal: AbortSignal,
): ComposerAutocomplete {
  if (!win) return { invalidate: () => {}, dispose: () => {} };

  const listbox = doc.createElement("div");
  listbox.id = "composer-autocomplete";
  listbox.className = "composer-ac";
  listbox.setAttribute("role", "listbox");
  listbox.setAttribute("aria-label", "行内引用与成员补全");
  listbox.hidden = true;
  doc.body.appendChild(listbox);

  let cache: { users: AutocompleteUser[]; items: AutocompleteItem[] } | null = null;
  let pendingFetch: Promise<{
    users: AutocompleteUser[];
    items: AutocompleteItem[];
  } | null> | null = null;
  let isComposing = false;
  let activeTextarea: HTMLTextAreaElement | null = null;
  let activeMatch: TriggerMatch | null = null;
  let candidates: AutocompleteCandidate[] = [];
  let selectedIndex = 0;

  const loadIndex = async () => {
    if (cache) return cache;
    if (pendingFetch) return pendingFetch;
    if (typeof win.fetch !== "function") return null;
    pendingFetch = win
      .fetch("/api/command-index", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) return null;
        const data = (await res.json()) as {
          users?: AutocompleteUser[];
          items?: AutocompleteItem[];
        };
        cache = {
          users: Array.isArray(data.users) ? data.users : [],
          items: Array.isArray(data.items) ? data.items : [],
        };
        return cache;
      })
      .catch(() => null)
      .finally(() => {
        pendingFetch = null;
      });
    return pendingFetch;
  };

  const close = () => {
    listbox.hidden = true;
    listbox.replaceChildren();
    if (activeTextarea) {
      activeTextarea.removeAttribute("aria-activedescendant");
    }
    activeTextarea = null;
    activeMatch = null;
    candidates = [];
    selectedIndex = 0;
  };

  const positionPopup = (textarea: HTMLTextAreaElement) => {
    const rect = textarea.getBoundingClientRect();
    const width = Math.min(340, Math.max(220, rect.width));
    const left = Math.max(8, Math.min(rect.left, (win.innerWidth || 1024) - width - 8));
    const spaceBelow = (win.innerHeight || 768) - rect.bottom;
    listbox.style.width = `${width}px`;
    listbox.style.left = `${left}px`;
    if (spaceBelow >= 180 || spaceBelow >= rect.top) {
      listbox.style.top = `${Math.min((win.innerHeight || 768) - 16, rect.bottom + 4)}px`;
      listbox.style.bottom = "auto";
    } else {
      listbox.style.top = "auto";
      listbox.style.bottom = `${Math.max(8, (win.innerHeight || 768) - rect.top + 4)}px`;
    }
  };

  const updateSelection = () => {
    const rows = listbox.querySelectorAll<HTMLElement>("[data-ac-option]");
    let activeId: string | null = null;
    rows.forEach((row, index) => {
      const selected = index === selectedIndex;
      row.classList.toggle("is-active", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) activeId = row.id;
    });
    if (activeTextarea) {
      if (activeId) activeTextarea.setAttribute("aria-activedescendant", activeId);
      else activeTextarea.removeAttribute("aria-activedescendant");
    }
  };

  const commitCandidate = (candidate: AutocompleteCandidate | undefined) => {
    if (!candidate || !activeTextarea || !activeMatch) return;
    const ta = activeTextarea;
    const value = ta.value;
    const before = value.slice(0, activeMatch.startIndex);
    const after = value.slice(activeMatch.endIndex);
    const inserted = `${candidate.insertText} `;
    ta.value = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;
    ta.setSelectionRange(nextCursor, nextCursor);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    close();
  };

  const renderCandidates = (textarea: HTMLTextAreaElement, match: TriggerMatch) => {
    if (!cache) return;
    const q = match.query.toLowerCase();
    const next: AutocompleteCandidate[] = [];
    if (match.sigil === "@") {
      for (const user of cache.users) {
        if (
          !q ||
          user.username.toLowerCase().includes(q) ||
          user.displayName.toLowerCase().includes(q)
        ) {
          next.push({
            id: `ac-user-${user.username}`,
            primary: `@${user.username}`,
            secondary: user.displayName,
            insertText: `@${user.username}`,
          });
          if (next.length >= MAX_RESULTS) break;
        }
      }
    } else {
      for (const item of cache.items) {
        if (
          !q ||
          item.id.toLowerCase().includes(q) ||
          item.title.toLowerCase().includes(q) ||
          (item.groupLabel?.toLowerCase().includes(q) ?? false)
        ) {
          next.push({
            id: `ac-item-${item.id}`,
            primary: item.id,
            secondary: item.title,
            insertText: item.id,
          });
          if (next.length >= MAX_RESULTS) break;
        }
      }
    }

    if (next.length === 0) {
      close();
      return;
    }

    activeTextarea = textarea;
    activeMatch = match;
    candidates = next;
    selectedIndex = 0;

    listbox.replaceChildren();
    next.forEach((entry, index) => {
      const option = doc.createElement("button");
      option.type = "button";
      option.id = `composer-ac-opt-${index}`;
      option.className = "composer-ac__option";
      option.setAttribute("role", "option");
      option.setAttribute("data-ac-option", String(index));

      const primary = doc.createElement("span");
      primary.className = "composer-ac__primary mono";
      primary.textContent = entry.primary;
      option.appendChild(primary);

      if (entry.secondary) {
        const secondary = doc.createElement("span");
        secondary.className = "composer-ac__secondary";
        secondary.textContent = entry.secondary;
        option.appendChild(secondary);
      }

      option.addEventListener("mousedown", (e) => {
        e.preventDefault();
        commitCandidate(candidates[index]);
      });

      listbox.appendChild(option);
    });

    positionPopup(textarea);
    listbox.hidden = false;
    updateSelection();
  };

  const evaluateTextarea = async (textarea: HTMLTextAreaElement) => {
    if (isComposing) {
      close();
      return;
    }
    const cursor = textarea.selectionStart ?? textarea.value.length;
    const match = detectComposerTrigger(textarea.value, cursor);
    if (!match) {
      close();
      return;
    }
    const data = await loadIndex();
    if (
      !data ||
      signal.aborted ||
      isComposing ||
      (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement !== textarea)
    ) {
      return;
    }
    const latestCursor = textarea.selectionStart ?? textarea.value.length;
    const latestMatch = detectComposerTrigger(textarea.value, latestCursor);
    if (!latestMatch) {
      close();
      return;
    }
    renderCandidates(textarea, latestMatch);
  };

  doc.addEventListener(
    "compositionstart",
    () => {
      isComposing = true;
      close();
    },
    { signal },
  );

  doc.addEventListener(
    "compositionend",
    (e) => {
      isComposing = false;
      if (e.target instanceof Element && e.target.tagName === "TEXTAREA") {
        void evaluateTextarea(e.target as HTMLTextAreaElement);
      }
    },
    { signal },
  );

  doc.addEventListener(
    "input",
    (e) => {
      if (e.target instanceof Element && e.target.tagName === "TEXTAREA") {
        void evaluateTextarea(e.target as HTMLTextAreaElement);
      }
    },
    { signal },
  );

  doc.addEventListener(
    "click",
    (e) => {
      if (e.target instanceof Element && e.target.tagName === "TEXTAREA") {
        void evaluateTextarea(e.target as HTMLTextAreaElement);
      } else if (!(e.target instanceof Node && listbox.contains(e.target))) {
        close();
      }
    },
    { signal },
  );

  doc.addEventListener(
    "keydown",
    (e) => {
      if (listbox.hidden || !activeTextarea || e.isComposing || isComposing) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        selectedIndex = (selectedIndex + 1) % candidates.length;
        updateSelection();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        selectedIndex = (selectedIndex - 1 + candidates.length) % candidates.length;
        updateSelection();
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        commitCandidate(candidates[selectedIndex]);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    },
    { signal, capture: true },
  );

  doc.addEventListener(
    "focusout",
    (e) => {
      if (e.target === activeTextarea) {
        win.setTimeout(() => {
          if (!signal.aborted && doc.activeElement !== activeTextarea) {
            close();
          }
        }, 80);
      }
    },
    { signal },
  );

  doc.addEventListener(
    "scroll",
    (e) => {
      if (listbox.hidden) return;
      if (e.target instanceof Node && listbox.contains(e.target)) return;
      close();
    },
    { signal, capture: true, passive: true },
  );

  win.addEventListener("resize", close, { signal, passive: true });

  return {
    invalidate: () => {
      cache = null;
    },
    dispose: () => {
      close();
      listbox.remove();
    },
  };
}
