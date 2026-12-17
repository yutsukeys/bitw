import { html } from "lit";
import { keyed } from "lit/directives/keyed.js";

import type { AuthState, ServerId, VaultCore } from "../core/types";

import { errorText, Light, navigate } from "./base";
import { repromptPassed } from "./gates";
import { icons } from "./icons";
import { type DraftType, DRAFT_TYPES } from "./item-edit";
import { cancelPrompt } from "./prompt";
import "./item-edit";
import "./item-view";
import "./list";
import "./login";
import "./settings";

type Route =
  | { name: "vault" }
  | { name: "trash" }
  | { name: "settings" }
  | { name: "item"; id: string }
  | { name: "edit"; id: string }
  | { name: "new"; type: DraftType };

function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/");
  switch (parts[0]) {
    case "trash":
      return { name: "trash" };
    case "settings":
      return { name: "settings" };
    case "item":
      return parts[1] ? { name: "item", id: parts[1] } : { name: "vault" };
    case "edit":
      return parts[1] ? { name: "edit", id: parts[1] } : { name: "vault" };
    case "new":
      return {
        name: "new",
        type: DRAFT_TYPES.includes(parts[1] as DraftType) ? (parts[1] as DraftType) : "login",
      };
    default:
      return { name: "vault" };
  }
}

export class FlatApp extends Light {
  static override properties = {
    auth: { state: true },
    route: { state: true },
    syncing: { state: true },
    syncError: { state: true },
    startError: { state: true },
    updateReady: { state: true },
  };
  declare core: VaultCore;
  declare auth: AuthState | null;
  declare route: Route;
  declare syncing: boolean;
  declare syncError: string | null;
  declare startError: string | null;
  declare updateReady: boolean;
  /** Which list the list pane shows: the last of vault/trash the user picked. */
  private listMode: "vault" | "trash" = "vault";

  constructor() {
    super();
    this.auth = null;
    this.route = parseRoute(location.hash);
    if (this.route.name === "trash") {
      this.listMode = "trash";
    }
    this.syncing = false;
    this.syncError = null;
    this.startError = null;
    this.updateReady = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("hashchange", this.onHash);
    this.addEventListener("sync", () => void this.sync());
    this.addEventListener("pointerdown", this.dismissToast);
    this.addEventListener("keydown", this.dismissToast);
    void this.boot();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("hashchange", this.onHash);
  }

  private dismissToast(): void {
    document.getElementById("toast")?.remove();
  }

  private onHash = (): void => {
    cancelPrompt();
    const previous = this.route;
    this.route = parseRoute(location.hash);
    if (!("id" in previous && "id" in this.route && previous.id === this.route.id)) {
      repromptPassed.clear();
    }
    if (this.route.name === "vault" || this.route.name === "trash") {
      this.listMode = this.route.name;
    }
  };

  private async boot(): Promise<void> {
    try {
      await this.core.start();
    } catch (e) {
      this.startError = errorText(e);
      return;
    }
    this.core.onState((s) => this.onAuth(s));
    this.onAuth(this.core.state());
  }

  private onAuth(s: AuthState): void {
    const was = this.auth?.status;
    this.auth = s;
    if (s.status !== "unlocked") {
      // Nothing decrypted outlives the lock: open prompts close, re-prompt passes are forgotten,
      // and the screens holding values are removed by the re-render.
      cancelPrompt();
      repromptPassed.clear();
      document.getElementById("toast")?.remove();
      if (was && s.status === "loggedOut") {
        navigate("/", true);
      }
    } else if (was !== "unlocked") {
      void this.sync();
    }
  }

  private async sync(): Promise<void> {
    if (this.syncing) {
      return;
    }
    this.syncing = true;
    this.syncError = null;
    try {
      await this.core.sync();
    } catch (e) {
      this.syncError =
        e instanceof Error && e.name === "Offline"
          ? "Offline, showing the saved vault"
          : errorText(e);
    } finally {
      this.syncing = false;
    }
  }

  /** Called when a new service worker took over. Reload at once unless that would lock the vault. */
  newVersion(): void {
    if (this.auth?.status === "unlocked") {
      this.updateReady = true;
    } else {
      location.reload();
    }
  }

  override render() {
    if (this.startError) {
      return html`<div class="auth">
        <h1>Vault</h1>
        <p class="err">Could not start: ${this.startError}</p>
        <button class="btn wide" @click=${() => location.reload()}>Try again</button>
      </div>`;
    }
    const a = this.auth;
    if (!a) {
      return html`<p class="flat-status" role="status">Opening vault…</p>`;
    }
    if (a.status === "loggedOut") {
      return html`<flat-login .core=${this.core}></flat-login>`;
    }
    if (a.status === "locked") {
      return html`<flat-unlock
        .core=${this.core}
        .email=${a.email}
        .server=${a.server}
      ></flat-unlock>`;
    }
    const r = this.route;
    const listRoute = r.name === "vault" || r.name === "trash";
    const tabs = r.name === "vault" || r.name === "trash" || r.name === "settings";
    const selected = r.name === "item" || r.name === "edit" ? r.id : null;
    const trash = r.name === "trash" || (r.name !== "vault" && this.listMode === "trash");
    return html`<div class="app ${listRoute ? "at-list" : "at-detail"} ${tabs ? "with-tabs" : ""}">
      <section class="pane list-pane">
        <flat-list
          .core=${this.core}
          .trash=${trash}
          .selected=${selected}
          .syncing=${this.syncing}
          .syncError=${this.syncError}
        ></flat-list>
      </section>
      <section class="pane detail-pane">
        ${keyed(selected, this.detail(r, a.email, a.server))}
      </section>
      <nav class="tabbar" aria-label="Sections">
        ${this.tab("Vault", icons.vault, !trash && r.name !== "settings", () => navigate("/", true))}
        ${this.tab("Trash", icons.trash, trash && r.name !== "settings", () => navigate("/trash", true))}
        ${this.tab("Settings", icons.gear, r.name === "settings", () => navigate("/settings", true))}
        ${this.tab("Lock", icons.lock, false, () => this.core.lock())}
      </nav>
    </div>`;
  }

  private tab(label: string, icon: unknown, on: boolean, go: () => void) {
    return html`<button class=${on ? "on" : ""} aria-current=${on ? "page" : "false"} @click=${go}>
      ${icon}<span>${label}</span>
    </button>`;
  }

  private detail(r: Route, email: string, server: ServerId) {
    switch (r.name) {
      case "item":
        return html`<flat-item-view .core=${this.core} .itemId=${r.id}></flat-item-view>`;
      case "edit":
        return html`<flat-item-edit
          .core=${this.core}
          .itemId=${r.id}
          .newType=${null}
        ></flat-item-edit>`;
      case "new":
        return html`<flat-item-edit
          .core=${this.core}
          .itemId=${null}
          .newType=${r.type}
        ></flat-item-edit>`;
      case "settings":
        return html`<flat-settings
          .core=${this.core}
          .email=${email}
          .server=${server}
          .syncing=${this.syncing}
          .syncError=${this.syncError}
          .updateReady=${this.updateReady}
        ></flat-settings>`;
      default:
        return html`<p class="empty">Pick an item</p>`;
    }
  }
}
customElements.define("flat-app", FlatApp);
