import { html, nothing } from "lit";

import type { ServerId, VaultCore } from "../core/types";

import { errorText, Light, relTime, serverLabel, toast } from "./base";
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
    let result: { changed: number; failed: number } | null = null;
    const ok = await openPrompt({
      title: "Change second password",
      message: "Use at least 6 characters. Keep your old password until all cards are updated.",
      fields: [
        { name: "old", label: "Current second password" },
        { name: "a", label: "New second password", autocomplete: "new-password" },
        { name: "b", label: "Repeat new password", autocomplete: "new-password" },
      ],
      confirmLabel: "Change",
      submit: ({ old, a, b }) => {
        if (!old) {
          return "Enter the current second password.";
        }
        const rule = secondPasswordRule(a, b);
        if (rule) {
          return rule;
        }
        return this.core.changeSecondPassword(old, a).then(
          (r) => {
            if (r.changed === 0) {
              return "No cards changed. Check your current password and connection.";
            }
            result = r;
            return null;
          },
          (err) => errorText(err),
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
            <span class="v"
              >${hasSecond ? "Set for locked cards" : "Set when you lock your first card"}</span
            >
          </div>
          ${hasSecond ? html`<button class="btn" @click=${this.changeSecond}>Change</button>` : nothing}
        </div>
        ${this.partialChange ? html`<p class="err pad" role="alert">${this.partialChange}</p>` : nothing}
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
