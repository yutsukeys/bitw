import { computed, signal } from "@angular/core";

/** How much of the visible list is selected; drives the header checkbox. */
export type SelectionState = "none" | "some" | "all";

/**
 * Id-based multi-selection for the vault manager table.
 *
 * Rows are keyed by cipher id, never by object: the cipher observables emit new objects on every
 * change, so identity-based selection would silently drop or keep stale rows.
 */
export class VaultManageSelection {
  private readonly _ids = signal<ReadonlySet<string>>(new Set());
  /** The last row toggled without shift; the start of the next shift-click range. */
  private anchor: string | null = null;

  readonly ids = this._ids.asReadonly();
  readonly count = computed(() => this._ids().size);

  has(id: string): boolean {
    return this._ids().has(id);
  }

  /**
   * Toggles one row. With `shift`, every row between the anchor and `id` (in visible order) takes
   * the state the clicked row is switching to, as in most file managers and mail clients.
   */
  toggle(id: string, shift: boolean, visibleIds: readonly string[]): void {
    const next = new Set(this._ids());
    const on = !next.has(id);
    const from = shift && this.anchor != null ? visibleIds.indexOf(this.anchor) : -1;
    const to = visibleIds.indexOf(id);

    if (from >= 0 && to >= 0) {
      const [start, end] = from < to ? [from, to] : [to, from];
      for (const rowId of visibleIds.slice(start, end + 1)) {
        if (on) {
          next.add(rowId);
        } else {
          next.delete(rowId);
        }
      }
    } else if (on) {
      next.add(id);
    } else {
      next.delete(id);
    }

    this.anchor = id;
    this._ids.set(next);
  }

  /** Selects (or deselects) every visible row, leaving rows that are not visible untouched. */
  setAll(visibleIds: readonly string[], on: boolean): void {
    const next = new Set(this._ids());
    for (const id of visibleIds) {
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
    }
    this._ids.set(next);
  }

  /** Header checkbox state for the given visible rows. */
  stateOf(visibleIds: readonly string[]): SelectionState {
    const ids = this._ids();
    let selected = 0;
    for (const id of visibleIds) {
      if (ids.has(id)) {
        selected++;
      }
    }
    if (selected === 0) {
      return "none";
    }
    return selected === visibleIds.length ? "all" : "some";
  }

  /** The selection and the shift-click anchor, to {@link restore} later. */
  snapshot(): { ids: string[]; anchor: string | null } {
    return { ids: [...this._ids()], anchor: this.anchor };
  }

  /** Puts back a {@link snapshot}; ids that no longer exist are dropped by the next prune. */
  restore(ids: readonly string[], anchor: string | null): void {
    this.anchor = anchor;
    this._ids.set(new Set(ids));
  }

  clear(): void {
    this.anchor = null;
    if (this._ids().size > 0) {
      this._ids.set(new Set());
    }
  }

  /** Drops ids that are no longer present (deleted, restored, filtered out). */
  prune(existingIds: Iterable<string>): void {
    const existing = existingIds instanceof Set ? existingIds : new Set(existingIds);
    if (this.anchor != null && !existing.has(this.anchor)) {
      this.anchor = null;
    }
    const current = this._ids();
    let changed = false;
    const next = new Set<string>();
    for (const id of current) {
      if (existing.has(id)) {
        next.add(id);
      } else {
        changed = true;
      }
    }
    if (changed) {
      this._ids.set(next);
    }
  }
}
