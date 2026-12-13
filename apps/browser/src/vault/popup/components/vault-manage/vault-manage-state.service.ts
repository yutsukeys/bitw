import { Injectable } from "@angular/core";

/** What the manager keeps across a visit to an item page in the same tab. */
export interface VaultManageSnapshot {
  /** The manager URL (search, filters, trash mode, sort) the snapshot belongs to. */
  url: string;
  ids: string[];
  anchor: string | null;
  scrollTop: number;
}

/**
 * Keeps the manager's selection and scroll position while the tab shows an item, an edit form or
 * a new-item form, so Back (or a delete that returns to the manager) lands where the user left.
 * Search, filters and sort already live in the URL; this holds what does not.
 *
 * Root-provided, so it outlives the manager component within the tab. One snapshot, taken back
 * once: a snapshot for a different manager URL is dropped, so a fresh view starts clean.
 */
@Injectable({ providedIn: "root" })
export class VaultManageStateService {
  private saved: VaultManageSnapshot | null = null;
  private readonly shown = new Set<string>();

  /**
   * Records that the user opened the item in this tab, which includes passing its master password
   * re-prompt. Memory only, so a reload or a new tab starts with nothing recorded.
   */
  markShown(id: string): void {
    this.shown.add(id);
  }

  /** Whether the item was opened in this tab since the page loaded. */
  wasShown(id: string): boolean {
    return this.shown.has(id);
  }

  save(snapshot: VaultManageSnapshot): void {
    this.saved = snapshot;
  }

  /** Returns the snapshot taken for `url` and forgets it, or `null`. */
  take(url: string): VaultManageSnapshot | null {
    const saved = this.saved;
    this.saved = null;
    return saved?.url === url ? saved : null;
  }
}
