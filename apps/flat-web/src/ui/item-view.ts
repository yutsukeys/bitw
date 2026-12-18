import { html, nothing } from "lit";

import type { ItemDetail, RevealedCard, VaultCore } from "../core/types";

import {
  copyText,
  errorText,
  formatCardNumber,
  goBack,
  launchUrl,
  Light,
  navigate,
  shortDate,
  toast,
  typeNames,
} from "./base";
import {
  askMasterPassword,
  askSecondPassword,
  cardExpiry,
  checkCardNote,
  type CopyField,
  repromptPassed,
} from "./gates";
import { icons, typeIcon } from "./icons";
import { confirmAction } from "./prompt";

const MASK = "••••••••";

interface RowOptions {
  /** Masked until revealed; the key names it in `shown`. */
  secret?: string;
  mono?: boolean;
  multiline?: boolean;
  copy?: boolean | string;
  open?: string | null;
  /** What Copy puts on the clipboard when it differs from the shown text. */
  copyValue?: string | null;
}

export class FlatItemView extends Light {
  static override properties = {
    itemId: {},
    detail: { state: true },
    error: { state: true },
    shown: { state: true },
    card: { state: true },
    totp: { state: true },
    historyOpen: { state: true },
    busy: { state: true },
  };
  declare core: VaultCore;
  declare itemId: string;
  declare detail: ItemDetail | null;
  declare error: string | null;
  declare shown: Set<string>;
  /** A locked card's secrets, after the second password, for as long as this view lives. */
  declare card: RevealedCard | null;
  declare totp: { code: string; remaining: number; period: number } | null;
  declare historyOpen: boolean;
  declare busy: boolean;
  private unsub: (() => void) | null = null;
  private unsubscribeKey?: () => void;
  private timer = 0;
  private generation = 0;
  private expiresAt = 0;

  constructor() {
    super();
    this.detail = null;
    this.error = null;
    this.shown = new Set();
    this.card = null;
    this.totp = null;
    this.historyOpen = false;
    this.busy = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = this.core.onVaultChange(() => void this.load());
    this.unsubscribeKey = this.core.onSecondPasswordForgotten(() => {
      this.card = null;
      this.requestUpdate();
    });
    this.timer = window.setInterval(() => this.tick(), 1000);
    document.addEventListener("visibilitychange", this.onVisible);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsubscribeKey?.();
    document.removeEventListener("visibilitychange", this.onVisible);
    clearInterval(this.timer);
    this.forget();
  }

  private onVisible = (): void => {
    if (!document.hidden) {
      void this.refreshTotp();
    }
  };

  private forget(): void {
    this.detail = null;
    this.card = null;
    this.shown = new Set();
    this.totp = null;
    this.historyOpen = false;
    this.generation++;
  }

  private async load(): Promise<void> {
    if (!this.isConnected || this.core.state().status !== "unlocked") {
      return;
    }
    const id = this.itemId;
    const generation = ++this.generation;
    try {
      const detail = await this.core.item(id);
      if (generation !== this.generation) {
        return;
      }
      if (this.card && !this.card.confirm && this.core.cardCheckStale()) {
        this.forget();
      } else if (
        this.detail &&
        (this.detail.revisionDate !== detail.revisionDate ||
          !!this.detail.card?.locked !== !!detail.card?.locked) &&
        this.card?.revisionDate !== detail.revisionDate
      ) {
        this.forget();
      }
      this.detail = detail;
      this.error = null;
      void this.refreshTotp();
    } catch (e) {
      if (generation === this.generation) {
        this.forget();
        this.error = errorText(e);
      }
    }
  }

  private get gated(): boolean {
    return !!this.detail?.reprompt && !repromptPassed.has(this.detail.id);
  }

  private async refreshTotp(): Promise<void> {
    if (!this.detail?.login?.totp || this.detail.deleted || this.gated) {
      this.totp = null;
      return;
    }
    const generation = this.generation;
    const next = await this.core.totp(this.detail.id).catch(() => null);
    if (generation !== this.generation) {
      return;
    }
    this.totp = next;
    if (next) {
      this.expiresAt = (Math.floor(Date.now() / 1000) + next.remaining) * 1000;
    }
  }

  private tick(): void {
    if (!this.totp) {
      return;
    }
    const remaining = Math.ceil((this.expiresAt - Date.now()) / 1000);
    if (remaining <= 0) {
      void this.refreshTotp();
    } else {
      this.totp = { ...this.totp, remaining };
    }
  }

  private toggle(key: string): void {
    const s = new Set(this.shown);
    if (s.has(key)) {
      s.delete(key);
    } else {
      s.add(key);
    }
    this.shown = s;
  }

  private async openGate(): Promise<void> {
    if (this.detail && (await askMasterPassword(this.core, this.detail.id))) {
      this.requestUpdate();
      void this.refreshTotp();
    }
  }

  private async revealCard(field?: CopyField): Promise<void> {
    const labels = {
      number: "Number copied",
      code: "Security code copied",
      expiry: "Expiry copied",
    };
    const opened = await askSecondPassword(
      this.core,
      this.itemId,
      !!this.detail?.card?.locked?.legacy,
      field && { field, label: labels[field] },
    );
    if (
      opened &&
      this.isConnected &&
      this.detail?.card?.locked &&
      (opened.revisionDate === this.detail.revisionDate || this.detail.card.locked.legacy)
    ) {
      this.card = opened;
      this.shown = new Set([...this.shown, "number", "code", "expiry"]);
      if (field === "code" && !opened.code) {
        toast("No security code saved");
      } else if (field === "expiry" && !cardExpiry(opened)) {
        toast("No expiry saved");
      }
    }
  }

  private async confirmCard(): Promise<void> {
    const card = this.card;
    if (card?.confirm) {
      await this.act(
        async () => {
          await card.confirm?.();
          if (card === this.card) {
            this.card = { ...card, confirm: undefined };
          }
        },
        "Password confirmed on this device",
        false,
      );
    }
  }

  private async setLocked(locked: boolean): Promise<void> {
    await this.act(
      async () => {
        this.card = null;
        await this.core.setCardLocked(this.itemId, locked);
        await this.load();
        this.shown = new Set(locked ? [] : ["number", "code"]);
      },
      "Saved on this device",
      false,
    );
  }

  private async edit(): Promise<void> {
    if (
      this.detail &&
      (!this.detail.reprompt || (await askMasterPassword(this.core, this.detail.id))) &&
      this.isConnected
    ) {
      navigate(`/edit/${this.itemId}`);
    }
  }

  private async act(action: () => Promise<void>, done: string, leave: boolean): Promise<void> {
    this.busy = true;
    try {
      await action();
      if (!this.isConnected) {
        return;
      }
      toast(done);
      if (leave) {
        goBack(this.detail?.deleted ? "/trash" : "/");
      }
    } catch (e) {
      if (this.isConnected) {
        toast(errorText(e), true);
      }
    } finally {
      this.busy = false;
    }
  }

  private async trash(): Promise<void> {
    if (
      await confirmAction(
        "Move to trash?",
        "You can restore it from the trash for 30 days.",
        "Move to trash",
      )
    ) {
      await this.act(() => this.core.trash(this.itemId), "Moved to trash", true);
    }
  }

  private async deleteForever(): Promise<void> {
    if (await confirmAction("Delete permanently?", "This can't be undone.", "Delete")) {
      await this.act(() => this.core.deletePermanently(this.itemId), "Deleted", true);
    }
  }

  override render() {
    const d = this.detail;
    const top = html`<header class="bar">
      <button
        class="icon back"
        aria-label="Back"
        @click=${() => goBack(d?.deleted ? "/trash" : "/")}
      >
        ${icons.back}
      </button>
      <span class="title">${d ? typeNames[d.type] : "Item"}</span>
      ${d && d.editable && !d.deleted ? html`<button class="btn" @click=${this.edit}>Edit</button>` : nothing}
    </header>`;
    if (!d) {
      return html`${top}
        <div class="scroll"><p class="empty">${this.error ?? ""}</p></div>`;
    }
    const folder = d.folderId ? this.core.folders().find((f) => f.id === d.folderId)?.name : null;
    const meta = [
      folder,
      d.organizationName,
      d.organizationName || !d.editable ? "read-only" : null,
      d.deleted ? "in trash" : null,
    ]
      .filter((s) => s)
      .join(" · ");
    return html`${top}
      <div class="scroll">
        <div class="head">
          <span class="lead">${typeIcon(d.type)}</span>
          <div>
            <h1>
              ${d.displayName ?? d.name}${d.favorite ? html` <span class="fav" title="Favourite">${icons.star}</span>` : nothing}
            </h1>
            <p class="s">${meta}</p>
          </div>
        </div>
        ${
          this.gated
            ? html`<div class="gate">
                <p class="mute">
                  This item asks for your master password before it shows its contents.
                </p>
                <button class="btn pri" @click=${this.openGate}>Show contents</button>
              </div>`
            : this.body(d)
        }
        <p class="foot">
          ${[
            `Updated ${shortDate(d.revisionDate)}`,
            d.creationDate ? `created ${shortDate(d.creationDate)}` : null,
          ]
            .filter((s) => s)
            .join(" · ")}
        </p>
        ${
          d.deleted
            ? html`<div class="acts pad">
                <button
                  class="btn pri"
                  ?disabled=${this.busy || !d.editable}
                  @click=${() => this.act(() => this.core.restore(this.itemId), "Restored", true)}
                >
                  Restore
                </button>
                <button
                  class="btn danger"
                  ?disabled=${this.busy || !d.editable}
                  @click=${this.deleteForever}
                >
                  Delete permanently
                </button>
              </div>`
            : d.editable
              ? html`<div class="acts pad">
                  <button class="link bad" ?disabled=${this.busy} @click=${this.trash}>
                    Move to trash
                  </button>
                </div>`
              : nothing
        }
      </div>`;
  }

  private body(d: ItemDetail) {
    return html`${this.loginRows(d)}${this.cardRows(d)}${this.identityRows(d)}${this.sshRows(d)}
    ${
      d.notes
        ? html`<h3 class="sec">Notes</h3>
            ${this.row("", d.notes, { multiline: true, copy: "Notes copied" })}`
        : nothing
    }
    ${
      d.fields.length
        ? html`<h3 class="sec">Custom fields</h3>
            ${d.fields.map((f, i) => {
              if (f.type === 2) {
                return this.row(f.name, f.value === "true" ? "Yes" : "No", {});
              }
              if (f.type === 3) {
                return this.row(f.name, `Linked to ${f.value ?? "—"}`, {});
              }
              return this.row(f.name, f.value, {
                secret: f.type === 1 ? `f${i}` : undefined,
                copy: true,
              });
            })}`
        : nothing
    }
    ${
      d.passwordHistory.length
        ? html`<button
              class="sec toggle"
              aria-expanded=${this.historyOpen}
              @click=${() => (this.historyOpen = !this.historyOpen)}
            >
              Password history · ${d.passwordHistory.length}
            </button>
            ${
              this.historyOpen
                ? d.passwordHistory.map((h, i) =>
                    this.row(shortDate(h.lastUsedDate), h.password, {
                      secret: `h${i}`,
                      mono: true,
                      copy: "Password copied",
                    }),
                  )
                : nothing
            }`
        : nothing
    }`;
  }

  private loginRows(d: ItemDetail) {
    const l = d.login;
    if (!l) {
      return nothing;
    }
    return html`${this.row("Username", l.username, { copy: "Username copied" })}
    ${this.row("Password", l.password, { secret: "password", mono: true, copy: "Password copied" })}
    ${
      l.totp
        ? this.totp
          ? html`<div class="f">
              <div class="kv">
                <span class="k">Verification code</span>
                <span class="v mono totp"
                  >${this.totp.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}
                  <span class="sec-left ${this.totp.remaining <= 5 ? "bad" : ""}"
                    >${this.totp.remaining}s</span
                  ></span
                >
              </div>
              <button
                class="icon"
                aria-label="Copy verification code"
                @click=${() => copyText(this.totp!.code, "Code copied")}
              >
                ${icons.copy}
              </button>
            </div>`
          : this.row(
              "Verification code",
              d.deleted ? "Not shown for deleted items" : "Invalid authenticator key",
              {},
            )
        : nothing
    }
    ${l.hasPasskey ? this.row("Passkey", "Saved", {}) : nothing}
    ${l.uris.map((u) =>
      this.row("Website", u.uri, { copy: "Website copied", open: launchUrl(u.uri) }),
    )}`;
  }

  private lockedRow(label: string, mask: string, field: CopyField) {
    return html`<div class="f">
      <div class="kv">
        <span class="k"
          >${label} <span class="lk" title="Locked with second password">${icons.lock}</span></span
        >
        <span class="v mono">${mask}</span>
      </div>
      <button
        class="icon"
        aria-label="Show ${label.toLowerCase()}"
        @click=${() => this.revealCard()}
      >
        ${icons.eye}
      </button>
      <button
        class="icon"
        aria-label="Copy ${label.toLowerCase()}"
        @click=${() => this.revealCard(field)}
      >
        ${icons.copy}
      </button>
    </div>`;
  }

  private cardRows(d: ItemDetail) {
    const c = d.card;
    if (!c) {
      return nothing;
    }
    const remembered = c.locked && this.core.secondPasswordRemembered();
    const values = this.card ?? c;
    const masked = c.locked && !this.card;
    return html`${this.row("Cardholder", c.cardholderName, { copy: "Name copied" })}
    ${
      masked
        ? this.lockedRow("Number", `•••• ${c.locked?.last4}`, "number")
        : this.row("Number", values.number ? formatCardNumber(values.number) : null, {
            secret: "number",
            mono: true,
            copy: "Number copied",
            copyValue: values.number,
          })
    }
    ${this.row("Brand", c.brand, {})}
    ${
      masked
        ? this.lockedRow("Expiry", "•• / ••••", "expiry")
        : this.row("Expiry", cardExpiry(values), {
            secret: c.locked ? "expiry" : undefined,
            copy: "Expiry copied",
          })
    }
    ${
      masked
        ? this.lockedRow("Security code", "•••", "code")
        : this.row("Security code", values.code, {
            secret: "code",
            mono: true,
            copy: "Security code copied",
          })
    }
    ${
      this.card?.confirm
        ? html`<div class="f">
            <p class="hint grow">${checkCardNote(this.core)}</p>
            <button class="btn" ?disabled=${this.busy} @click=${this.confirmCard}>
              That's right
            </button>
          </div>`
        : nothing
    }
    ${this.card?.migrationPending ? html`<p class="hint pad">Couldn’t update this older card. It stays in its original format.</p>` : nothing}
    ${
      remembered
        ? html`<p class="hint pad">
            Second password remembered ·
            <button class="link" @click=${() => this.core.forgetSecondPassword()}>
              Forget now
            </button>
          </p>`
        : nothing
    }
    ${
      c.locked?.legacy
        ? nothing
        : html`<div class="f">
            <span class="hint grow">On this device</span>
            <button class="link" ?disabled=${this.busy} @click=${() => this.setLocked(!c.locked)}>
              ${c.locked ? "Not locked" : "Locked with second password"}
            </button>
          </div>`
    }`;
  }

  private identityRows(d: ItemDetail) {
    const i = d.identity;
    if (!i) {
      return nothing;
    }
    const name = [i.title, i.firstName, i.middleName, i.lastName].filter((s) => s).join(" ");
    const cityLine = [i.city, i.state, i.postalCode].filter((s) => s).join(", ");
    const address = [i.address1, i.address2, i.address3, cityLine, i.country]
      .filter((s) => s)
      .join("\n");
    return html`${this.row("Name", name || null, { copy: "Name copied" })}
    ${this.row("Username", i.username, { copy: "Username copied" })}
    ${this.row("Company", i.company, { copy: "Company copied" })}
    ${this.row("Email", i.email, { copy: "Email copied" })}
    ${this.row("Phone", i.phone, { copy: "Phone copied" })}
    ${this.row("Address", address || null, { multiline: true, copy: "Address copied" })}
    ${this.row("Social security number", i.ssn, { secret: "ssn", mono: true, copy: "Copied" })}
    ${this.row("Passport number", i.passportNumber, { secret: "passport", mono: true, copy: "Copied" })}
    ${this.row("License number", i.licenseNumber, { secret: "license", mono: true, copy: "Copied" })}`;
  }

  private sshRows(d: ItemDetail) {
    const k = d.sshKey;
    if (!k) {
      return nothing;
    }
    return html`${this.row("Private key", k.privateKey, { secret: "private", mono: true, multiline: true, copy: "Private key copied" })}
    ${this.row("Public key", k.publicKey, { mono: true, multiline: true, copy: "Public key copied" })}
    ${this.row("Fingerprint", k.fingerprint, { mono: true, copy: "Fingerprint copied" })}`;
  }

  private row(label: string, value: string | null, o: RowOptions) {
    if (value === null || value === "") {
      return nothing;
    }
    const hidden = o.secret !== undefined && !this.shown.has(o.secret);
    const copyLabel = typeof o.copy === "string" ? o.copy : "Copied";
    const copyValue = o.copyValue ?? value;
    const touch = (copy: boolean) => {
      if (
        this.detail?.card?.locked &&
        (o.secret === "number" || o.secret === "code" || o.secret === "expiry")
      ) {
        this.core.touchSecondPassword();
        // On resume the deadline can pass before the timeout callback runs.
        if (!this.card) {
          void this.revealCard(copy ? o.secret : undefined);
          return false;
        }
      }
      return true;
    };
    return html`<div class="f ${o.multiline && !hidden ? "top" : ""}">
      <div class="kv">
        ${label ? html`<span class="k">${label}</span>` : nothing}
        <span class="v ${o.mono ? "mono" : ""} ${o.multiline && !hidden ? "pre" : ""}"
          >${hidden ? MASK : value}</span
        >
      </div>
      ${
        o.open
          ? html`<a
              class="icon"
              href=${o.open}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open ${value}"
              >${icons.open}</a
            >`
          : nothing
      }
      ${
        o.secret !== undefined
          ? html`<button
              class="icon"
              aria-label=${hidden ? `Show ${label || "value"}` : `Hide ${label || "value"}`}
              @click=${() => {
                if (!hidden || touch(false)) {
                  this.toggle(o.secret!);
                }
              }}
            >
              ${hidden ? icons.eye : icons.eyeOff}
            </button>`
          : nothing
      }
      ${
        o.copy
          ? html`<button
              class="icon"
              aria-label="Copy ${label || "value"}"
              @click=${() => {
                if (touch(true)) {
                  void copyText(copyValue, copyLabel);
                }
              }}
            >
              ${icons.copy}
            </button>`
          : nothing
      }
    </div>`;
  }
}
customElements.define("flat-item-view", FlatItemView);
