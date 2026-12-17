import { html, nothing } from "lit";

import type { ServerId, VaultCore } from "../core/types";

import { confirmCardHelp, errorText, Light, relTime, serverLabel, toast } from "./base";
import { secondPasswordRule } from "./gates";
import { confirmAction, openPrompt } from "./prompt";

const AUTO_LOCK = [
  { value: 0, label: "When the app is hidden" },
  { value: 1, label: "1 minute" },
  { value: 5, label: "5 minutes" },
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 240, label: "4 hours" },
];

export class FlatSettings extends Light {
  static override properties = {
    partialChange: { state: true },
    syncError: {},
    syncing: { type: Boolean },
    updateReady: { type: Boolean },
  };
  declare core: VaultCore;
  private partialChange: string | null = null;
  declare email: string;
  declare server: ServerId;
  declare syncError: string | null;
  declare syncing: boolean;
  declare updateReady: boolean;

  constructor() {
    super();
    this.syncing = false;
    this.updateReady = false;
  }

  private async setAutoLock(e: Event): Promise<void> {
    const minutes = Number((e.target as HTMLSelectElement).value);
    try {
      await this.core.updateSettings({ autoLockMinutes: minutes });
      this.requestUpdate();
    } catch (err) {
      toast(errorText(err), true);
    }
  }

  private async changeSecond(): Promise<void> {
    if (!this.core.hasCardCheck()) {
      return;
    }
    let result: { changed: number; failed: number } | null = null;
    const cards = this.core.items().filter((i) => i.type === "card" && !i.organizationName);
    const ok = await openPrompt({
      title: "Change second password",
      message:
        "Select only cards locked with the current password. Selecting a plain card will scramble its real details. Unchecked cards stay unchanged.",
      choices: cards.map((c) => ({
        id: c.id,
        label: [c.name, c.subtitle, c.deleted ? "Trash" : null].filter(Boolean).join(" · "),
        checked: c.cardLocked,
      })),
      fields: [
        { name: "old", label: "Current second password" },
        { name: "a", label: "New second password (6+ characters)", autocomplete: "new-password" },
        { name: "b", label: "Repeat new password", autocomplete: "new-password" },
      ],
      confirmLabel: "Change",
      submit: ({ old, a, b }, _signal, selected) => {
        if (!selected.length) {
          return "Select at least one card.";
        }
        if (!old) {
          return "Enter the current second password.";
        }
        const rule = secondPasswordRule(a, b);
        if (rule) {
          return rule;
        }
        return this.core.changeSecondPassword(old, a, selected).then(
          (r) => {
            if (r.changed === 0) {
              return "No cards changed. Check your current password and connection.";
            }
            result = r;
            return null;
          },
          (err) => {
            this.requestUpdate();
            return errorText(err);
          },
        );
      },
    });
    if (ok && result) {
      const r: { changed: number; failed: number } = result;
      this.partialChange = r.failed
        ? `Updated ${r.changed}. Could not update ${r.failed}. Keep your old password for those cards.`
        : null;
      if (!this.partialChange) {
        toast(`Changed on ${r.changed} ${r.changed === 1 ? "card" : "cards"}`);
      }
      this.requestUpdate();
    }
  }

  private async undoChange(): Promise<void> {
    const ok = await openPrompt({
      title: "Undo last change?",
      message:
        "This restores the previous second password and replaces the number, security code and expiry on the selected cards. Any later edits to those details will be lost.",
      confirmLabel: "Undo",
      danger: true,
      submit: () => this.core.undoLastSecondPasswordChange().then(() => null, errorText),
    });
    if (ok) {
      this.partialChange = null;
      this.requestUpdate();
      toast("Restored previous card details and second password");
    }
  }

  private async logout(): Promise<void> {
    if (
      await confirmAction(
        "Log out?",
        "This device forgets the account and its saved vault.",
        "Log out",
      )
    ) {
      await this.core.logout().catch((err) => toast(errorText(err), true));
    }
  }

  override render() {
    const minutes = this.core.settings().autoLockMinutes;
    const options = AUTO_LOCK.some((o) => o.value === minutes)
      ? AUTO_LOCK
      : [...AUTO_LOCK, { value: minutes, label: `${minutes} minutes` }];
    const hasSecond = this.core.hasSecondPassword();
    const confirmed = this.core.hasCardCheck();
    const checkStatus = confirmed
      ? "Confirmed on this device"
      : this.core.cardCheckStale()
        ? "Confirm again on this device"
        : "Unconfirmed on this device";
    const lastChange = this.core.lastSecondPasswordChange();
    const hasCards = this.core.items().some((i) => i.type === "card" && !i.organizationName);
    return html`<header class="bar"><span class="title">Settings</span></header>
      <div class="scroll">
        <div class="f">
          <div class="kv"><span class="k">Account</span><span class="v">${this.email}</span></div>
        </div>
        <div class="f">
          <div class="kv">
            <span class="k">Server</span
            ><span class="v">${serverLabel(this.core, this.server)}</span>
          </div>
        </div>
        <div class="f">
          <div class="kv">
            <span class="k">Vault</span
            ><span class="v"
              >${this.syncing ? "Syncing…" : `Synced ${relTime(this.core.lastSync())}`}</span
            >
          </div>
          <button
            class="btn"
            ?disabled=${this.syncing}
            @click=${() => this.dispatchEvent(new CustomEvent("sync", { bubbles: true }))}
          >
            Sync
          </button>
        </div>
        ${this.syncError ? html`<p class="err pad" role="status">${this.syncError}</p>` : nothing}
        <label class="f">
          <div class="kv"><span class="k">Lock in background after</span></div>
          <select class="inline" @change=${this.setAutoLock}>
            ${options.map((o) => html`<option value=${o.value} ?selected=${o.value === minutes}>${o.label}</option>`)}
          </select>
        </label>
        <div class="f">
          <div class="kv">
            <span class="k">Second password</span>
            <span class="v">${hasSecond ? checkStatus : "Set when you lock your first card"}</span>
          </div>
          ${hasCards ? html`<button class="btn" ?disabled=${!confirmed} @click=${this.changeSecond}>Change</button>` : nothing}
        </div>
        ${hasCards && !confirmed ? html`<p class="hint pad">${confirmCardHelp}</p>` : nothing}
        ${this.partialChange ? html`<p class="err pad" role="alert">${this.partialChange}</p>` : nothing}
        ${
          lastChange
            ? html`<div class="f">
                <div class="kv">
                  <span class="k">Local backup</span
                  ><span class="v">${lastChange.toLocaleString()}</span>
                </div>
                <button class="btn" ?disabled=${!confirmed} @click=${this.undoChange}>
                  Undo last change
                </button>
              </div>`
            : nothing
        }
        <div class="acts pad">
          <button class="btn" @click=${() => this.core.lock()}>Lock vault</button>
          <button class="btn danger" @click=${this.logout}>Log out</button>
        </div>
        <p class="foot">
          Version ${this.core.version}
          ${this.updateReady ? html` · <button class="link" @click=${() => location.reload()}>Update ready, reload</button>` : nothing}
        </p>
      </div>`;
  }
}
customElements.define("flat-settings", FlatSettings);
