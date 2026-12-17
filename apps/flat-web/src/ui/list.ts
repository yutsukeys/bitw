import { html, nothing } from "lit";

import type { ItemSummary, ItemType, VaultCore } from "../core/types";

import { Light, navigate, relTime } from "./base";
import { icons, typeIcon } from "./icons";

type TypeFilter = "all" | Exclude<ItemType, "other">;
const TYPE_TABS: { id: TypeFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "login", label: "Login" },
  { id: "card", label: "Card" },
  { id: "identity", label: "Identity" },
  { id: "note", label: "Note" },
  { id: "sshKey", label: "SSH key" },
];
/** Folder filter values besides folder ids. */
const ANY_FOLDER = "*";
const NO_FOLDER = "-";

export class FlatList extends Light {
  static override properties = {
    trash: { type: Boolean },
    selected: {},
    syncing: { type: Boolean },
    syncError: {},
    query: { state: true },
    type: { state: true },
    folder: { state: true },
  };
  declare core: VaultCore;
  declare trash: boolean;
  declare selected: string | null;
  declare syncing: boolean;
  declare syncError: string | null;
  declare query: string;
  declare type: TypeFilter;
  declare folder: string;
  private unsub: (() => void) | null = null;
  private clock = 0;

  constructor() {
    super();
    this.trash = false;
    this.selected = null;
    this.syncing = false;
    this.syncError = null;
    this.query = "";
    this.type = "all";
    this.folder = ANY_FOLDER;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = this.core.onVaultChange(() => this.requestUpdate());
    // Keeps "synced N min ago" honest.
    this.clock = window.setInterval(() => this.requestUpdate(), 30_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    clearInterval(this.clock);
  }

  override willUpdate(changes: Map<string, unknown>): void {
    if (changes.has("trash")) {
      this.query = "";
    }
    if (
      this.folder !== ANY_FOLDER &&
      this.folder !== NO_FOLDER &&
      !this.core.folders().some((f) => f.id === this.folder)
    ) {
      this.folder = ANY_FOLDER;
    }
  }

  override updated(changes: Map<string, unknown>): void {
    if (["query", "type", "folder", "trash"].some((key) => changes.has(key))) {
      this.querySelector(".list")?.scrollTo(0, 0);
    }
  }

  private visible(): ItemSummary[] {
    const q = this.query.trim().toLowerCase();
    const folder = this.folder;
    return this.core.items().filter((i) => {
      if (i.deleted !== this.trash) {
        return false;
      }
      if (!this.trash) {
        if (this.type !== "all" && i.type !== this.type) {
          return false;
        }
        if (
          folder === NO_FOLDER
            ? i.folderId !== null
            : folder !== ANY_FOLDER && i.folderId !== folder
        ) {
          return false;
        }
      }
      return !q || i.name.toLowerCase().includes(q) || i.subtitle.toLowerCase().includes(q);
    });
  }

  private add(): void {
    const t = this.type === "all" || this.type === "sshKey" ? "login" : this.type;
    navigate(`/new/${t}`);
  }

  override render() {
    const items = this.visible();
    const favs = this.trash ? [] : items.filter((i) => i.favorite);
    const rest = this.trash ? items : items.filter((i) => !i.favorite);
    const folders = this.core.folders();
    const filtered =
      this.query.trim() !== "" ||
      (!this.trash && (this.type !== "all" || this.folder !== ANY_FOLDER));
    return html`<header class="bar">
        <label class="search">
          ${icons.search}
          <input
            type="search"
            placeholder=${this.trash ? "Search trash" : "Search vault"}
            aria-label="Search"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="search"
            .value=${this.query}
            @input=${(e: InputEvent) => (this.query = (e.target as HTMLInputElement).value)}
          />
        </label>
        <button
          class="icon"
          aria-label="Sync vault"
          title="Sync vault"
          ?disabled=${this.syncing}
          @click=${() => this.dispatchEvent(new CustomEvent("sync", { bubbles: true }))}
        >
          ${icons.sync}
        </button>
        ${
          folders.length && !this.trash
            ? html`<label
                class="icon folder ${this.folder !== ANY_FOLDER ? "acc" : ""}"
                title="Folder"
                >${icons.folder}<select
                  aria-label="Folder"
                  @change=${(e: Event) => {
                    this.folder = (e.target as HTMLSelectElement).value;
                  }}
                >
                  <option value=${ANY_FOLDER} ?selected=${this.folder === ANY_FOLDER}>
                    All folders
                  </option>
                  ${folders.map((f) => html`<option value=${f.id} ?selected=${this.folder === f.id}>${f.name}</option>`)}
                  <option value=${NO_FOLDER} ?selected=${this.folder === NO_FOLDER}>
                    No folder
                  </option>
                </select></label
              >`
            : nothing
        }
        ${
          this.trash
            ? nothing
            : html`<button
                class="icon acc"
                aria-label="New item"
                title="New item"
                @click=${this.add}
              >
                ${icons.plus}
              </button>`
        }
      </header>
      ${
        this.trash
          ? nothing
          : html`<nav class="filters">
              <div class="chips" role="tablist" aria-label="Type">
                ${TYPE_TABS.map(
                  (t) =>
                    html`<button
                      role="tab"
                      aria-selected=${this.type === t.id}
                      class=${this.type === t.id ? "on" : ""}
                      @click=${() => {
                        this.type = t.id;
                      }}
                    >
                      ${t.label}
                    </button>`,
                )}
              </div>
            </nav>`
      }
      ${
        !this.trash && this.folder !== ANY_FOLDER
          ? html`<button class="folder-active" @click=${() => (this.folder = ANY_FOLDER)}>
              ${folders.find((f) => f.id === this.folder)?.name ?? "No folder"} · Clear filter
            </button>`
          : nothing
      }
      ${this.syncError ? html`<p class="err pad" role="status">${this.syncError}</p>` : nothing}
      <div class="scroll list">
        ${
          items.length === 0
            ? html`<p class="empty">
                ${filtered ? "No matches" : this.trash ? "Trash is empty" : "No items"}
              </p>`
            : nothing
        }
        ${favs.length && rest.length ? html`<h3 class="sec">Favourites</h3>` : nothing}
        ${favs.map((i) => this.row(i))}
        ${favs.length && rest.length ? html`<h3 class="sec">Other</h3>` : nothing}
        ${rest.map((i) => this.row(i))}
        ${this.trash ? html`<p class="foot">Items in trash are deleted for good after 30 days.</p>` : this.footer(items.length)}
      </div>`;
  }

  private footer(count: number) {
    const status = this.syncing ? "Syncing…" : `Synced ${relTime(this.core.lastSync())}`;
    return html`<p class="foot">${count} ${count === 1 ? "item" : "items"} · ${status}</p>`;
  }

  private row(i: ItemSummary) {
    const meta = [i.subtitle, i.organizationName].filter((s) => s).join(" · ");
    return html`<a
      class="row ${this.selected === i.id ? "sel" : ""}"
      href="#/item/${i.id}"
      @click=${(e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) {
          return;
        }
        e.preventDefault();
        // Moving between items in the two-pane layout should not pile up history entries.
        navigate(`/item/${i.id}`, this.selected !== null);
      }}
    >
      <span class="lead">
        ${
          i.iconUrl
            ? html`<img
                src=${i.iconUrl}
                alt=""
                loading="lazy"
                referrerpolicy="no-referrer"
                @load=${(e: Event) => (e.target as HTMLElement).classList.remove("gone")}
                @error=${(e: Event) => (e.target as HTMLElement).classList.add("gone")}
              />`
            : nothing
        }
        ${typeIcon(i.type)}
      </span>
      <span class="txt">
        <span class="t"
          >${i.name}${i.cardLocked ? html` <span class="tag" title="Number, security code and expiry need the second password">${icons.lock}</span>` : nothing}</span
        >
        ${meta ? html`<span class="s">${meta}</span>` : nothing}
      </span>
    </a>`;
  }
}
customElements.define("flat-list", FlatList);
