// A small link from the menus (the tab menu, the editor menu) to the History list
// and to Undo agent change (ARCHITECTURE.md 3.5). main.ts owns the documents, so it
// registers the functions, and the menus only call them. No import cycle.

let openHistory: ((docId: string) => void) | null = null;
let outside: ((docId: string, which: 'undo' | 'redo') => void) | null = null;
let canStep: ((docId: string, which: 'undo' | 'redo') => boolean) | null = null;

export function setHistoryOpener(fn: (docId: string) => void) {
  openHistory = fn;
}

export function setOutsideRunner(run: (docId: string, which: 'undo' | 'redo') => void, can: (docId: string, which: 'undo' | 'redo') => boolean) {
  outside = run;
  canStep = can;
}

export function showHistory(docId: string) {
  openHistory?.(docId);
}

export function runOutsideStep(docId: string, which: 'undo' | 'redo') {
  outside?.(docId, which);
}

/** True when the tab has a step to undo (or redo). A step with a conflict counts, and the command then explains it. */
export function hasOutsideStep(docId: string, which: 'undo' | 'redo'): boolean {
  return canStep?.(docId, which) ?? false;
}
