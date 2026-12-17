import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";

import { canHideExpiry, isLegacyCardLockField } from "@bitwarden/common/vault/second-password";

import type {
  CardLockChange,
  CustomField,
  IdentityDetail,
  ItemDetail,
  ItemDraft,
  VaultCore,
} from "../core/types";

import { confirmCardHelp, errorText, goBack, Light, navigate, toast, typeNames } from "./base";
import "./generator";
import {
  askMasterPassword,
  askSecondPassword,
  type CardOpened,
  chooseOrCheckSecondPassword,
  repromptPassed,
} from "./gates";
import { icons } from "./icons";
import { confirmAction, openPrompt } from "./prompt";

export type DraftType = ItemDraft["type"];
export const DRAFT_TYPES: DraftType[] = ["login", "card", "identity", "note"];

const BRANDS = [
  "Visa",
  "Mastercard",
  "Amex",
  "Discover",
  "Diners Club",
  "JCB",
  "Maestro",
  "UnionPay",
  "RuPay",
  "Other",
];
const NEW_FOLDER = "__new";

const IDENTITY_GROUPS: { label: string; fields: [keyof IdentityDetail, string][] }[] = [
  {
    label: "Name",
    fields: [
      ["title", "Title"],
      ["firstName", "First name"],
      ["middleName", "Middle name"],
      ["lastName", "Last name"],
    ],
  },
  {
    label: "Contact",
    fields: [
      ["email", "Email"],
      ["phone", "Phone"],
      ["username", "Username"],
      ["company", "Company"],
    ],
  },
  {
    label: "Address",
    fields: [
      ["address1", "Address 1"],
      ["address2", "Address 2"],
      ["address3", "Address 3"],
      ["city", "City / town"],
      ["state", "State / province"],
      ["postalCode", "Postal code"],
      ["country", "Country"],
    ],
  },
  {
    label: "Identification",
    fields: [
      ["ssn", "Social security number"],
      ["passportNumber", "Passport number"],
      ["licenseNumber", "License number"],
    ],
  },
];

function emptyIdentity(): IdentityDetail {
  return {
    title: null,
    firstName: null,
    middleName: null,
    lastName: null,
    company: null,
    email: null,
    phone: null,
    username: null,
    address1: null,
    address2: null,
    address3: null,
    city: null,
    state: null,
    postalCode: null,
    country: null,
    ssn: null,
    passportNumber: null,
    licenseNumber: null,
  };
}

function emptyCard(): NonNullable<ItemDraft["card"]> {
  return {
    cardholderName: null,
    brand: null,
    expMonth: null,
    expYear: null,
    number: null,
    code: null,
    lock: { mode: "none" },
  };
}

function emptyLogin(): NonNullable<ItemDraft["login"]> {
  return { username: null, password: null, totp: null, uris: [{ uri: "", match: null }] };
}

function withType(d: ItemDraft, type: DraftType): ItemDraft {
  return {
    ...d,
    type,
    login: type === "login" ? (d.login ?? emptyLogin()) : d.login,
    card: type === "card" ? (d.card ?? emptyCard()) : d.card,
    identity: type === "identity" ? (d.identity ?? emptyIdentity()) : d.identity,
  };
}

function newDraft(type: DraftType, folderId: string | null): ItemDraft {
  return withType(
    {
      id: null,
      type,
      name: "",
      notes: null,
      favorite: false,
      folderId,
      fields: [],
      login: null,
      card: null,
      identity: null,
    },
    type,
  );
}

function toDraft(d: ItemDetail): ItemDraft | null {
  if (!DRAFT_TYPES.includes(d.type as DraftType)) {
    return null;
  }
  return {
    id: d.id,
    type: d.type as DraftType,
    name: d.name,
    notes: d.notes,
    favorite: d.favorite,
    folderId: d.folderId,
    fields: d.fields.map((f) => ({ ...f })),
    login: d.login
      ? {
          username: d.login.username,
          password: d.login.password,
          totp: d.login.totp,
          uris: d.login.uris.map((u) => ({ ...u })),
        }
      : null,
    card: d.card
      ? {
          cardholderName: d.card.cardholderName,
          brand: d.card.brand,
          expMonth: d.card.expMonth,
          expYear: d.card.expYear,
          number: d.card.number,
          code: d.card.code,
          lock: d.card.locked ? { mode: "keep" } : { mode: "none" },
        }
      : null,
    identity: d.identity ? { ...d.identity } : null,
  };
}

const orNull = (v: string) => (v === "" ? null : v);

export class FlatItemEdit extends Light {
  static override properties = {
    itemId: {},
    newType: {},
    draft: { state: true },
    original: { state: true },
    loadError: { state: true },
    error: { state: true },
    busy: { state: true },
    showPassword: { state: true },
    generator: { state: true },
    lockOn: { state: true },
    opened: { state: true },
  };
  declare core: VaultCore;
  declare itemId: string | null;
  declare newType: DraftType | null;
  declare draft: ItemDraft | null;
  declare original: ItemDetail | null;
  declare loadError: string | null;
  declare error: string | null;
  declare busy: boolean;
  declare showPassword: boolean;
  declare generator: boolean;
  /** The card's "lock with second password" switch. */
  declare lockOn: boolean;
  /** A locked card opened with the second password during this edit ("Change" or switching the lock off). */
  declare opened: CardOpened | null;
  private dirty = false;
  private nameEdited = false;
  private brandEdited = false;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.itemId = null;
    this.newType = null;
    this.draft = null;
    this.original = null;
    this.loadError = null;
    this.error = null;
    this.busy = false;
    this.showPassword = false;
    this.generator = false;
    this.lockOn = true;
    this.opened = null;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = this.core.onVaultChange(() => {
      if (this.wasLocked && !this.core.hasCardCheck() && this.draft?.card) {
        // A sync can finish while this form is open. Keep unrelated edits.
        this.opened = null;
        this.lockOn = true;
        Object.assign(this.draft.card, { number: null, code: null, expMonth: null, expYear: null });
        this.requestUpdate();
      }
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    // The edit's copy of decrypted values goes with the screen.
    this.draft = null;
    this.original = null;
    this.opened = null;
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("itemId") || changed.has("newType")) {
      void this.load();
    }
  }

  private async load(): Promise<void> {
    this.dirty = false;
    this.nameEdited = false;
    this.brandEdited = false;
    this.opened = null;
    this.error = null;
    this.loadError = null;
    if (!this.itemId) {
      this.original = null;
      this.draft = newDraft(this.newType ?? "login", null);
      this.lockOn = true;
      return;
    }
    const id = this.itemId;
    try {
      const d = await this.core.item(id);
      if (!this.isConnected || id !== this.itemId) {
        return;
      }
      if (!d.editable || d.deleted) {
        this.loadError = d.deleted
          ? "Restore the item to edit it."
          : "This item is read-only here.";
        return;
      }
      if (d.reprompt && !repromptPassed.has(d.id) && !(await askMasterPassword(this.core, d.id))) {
        if (this.isConnected) {
          goBack(`/item/${id}`);
        }
        return;
      }
      if (!this.isConnected) {
        return;
      }
      const draft = toDraft(d);
      if (!draft) {
        this.loadError = `${typeNames[d.type]} items can't be edited here.`;
        return;
      }
      this.original = d;
      this.draft = draft;
      this.lockOn = !!d.card?.locked;
    } catch (e) {
      this.loadError = errorText(e);
    }
  }

  private get wasLocked(): boolean {
    return !!this.original?.card?.locked;
  }

  private async leave(): Promise<void> {
    if (
      this.dirty &&
      !(await confirmAction("Discard changes?", "Your edits to this item will be lost.", "Discard"))
    ) {
      return;
    }
    goBack(this.itemId ? `/item/${this.itemId}` : "/");
  }

  private changed(): void {
    this.dirty = true;
    this.error = null;
  }

  private text(
    obj: Record<string, unknown>,
    key: string,
    label: string,
    opts: {
      type?: string;
      mono?: boolean;
      inputmode?: string;
      autocomplete?: string;
      onInput?: () => void;
    } = {},
  ) {
    return html`<label class="fld"
      ><span>${label}</span
      ><input
        type=${opts.type ?? "text"}
        class=${opts.mono ? "mono" : ""}
        inputmode=${opts.inputmode ?? "text"}
        autocomplete=${opts.autocomplete ?? "off"}
        autocapitalize="off"
        spellcheck="false"
        .value=${live((obj[key] as string | null) ?? "")}
        @input=${(e: Event) => {
          obj[key] = orNull((e.target as HTMLInputElement).value);
          opts.onInput?.();
        }}
    /></label>`;
  }

  private async onFolder(e: Event): Promise<void> {
    const select = e.target as HTMLSelectElement;
    const draft = this.draft!;
    if (select.value !== NEW_FOLDER) {
      draft.folderId = select.value || null;
      return;
    }
    let created: string | null = null;
    await openPrompt({
      title: "New folder",
      fields: [{ name: "name", label: "Folder name", type: "text" }],
      confirmLabel: "Create",
      submit: ({ name }) => {
        if (!name.trim()) {
          return "Enter a name.";
        }
        return this.core.createFolder(name.trim()).then(
          (f) => {
            created = f.id;
            return null;
          },
          (err) => errorText(err),
        );
      },
    });
    if (created) {
      draft.folderId = created;
    }
    this.requestUpdate();
    await this.updateComplete;
    select.value = draft.folderId ?? "";
  }

  /** The card lock switch. Turning a locked card's lock off needs its values back first. */
  private async onLockSwitch(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const on = input.checked;
    if (!on && this.wasLocked && !this.opened) {
      input.checked = true;
      const opened = await this.openForEdit();
      if (!opened) {
        return;
      }
      this.fillOpened(opened);
    }
    this.lockOn = on;
    this.changed();
  }

  private async changeLocked(): Promise<void> {
    const opened = await this.openForEdit();
    if (opened) {
      this.fillOpened(opened);
    }
  }

  private async openForEdit() {
    if (!this.core.hasCardCheck()) {
      this.error = confirmCardHelp;
      return null;
    }
    const opened = await askSecondPassword(this.core, this.itemId!, "edit");
    if (!opened || !this.isConnected) {
      return null;
    }
    if (opened.migrationPending) {
      this.error =
        "Couldn’t update the older card. Check your connection and card details before editing.";
      return null;
    }
    if (opened.confirm || !this.core.hasCardCheck()) {
      this.error = confirmCardHelp;
      return null;
    }
    return opened;
  }

  private fillOpened(opened: CardOpened): void {
    if (!this.isConnected || !this.draft?.card) {
      return;
    }
    this.opened = opened;
    this.draft.card.number = opened.number;
    this.draft.card.code = opened.code;
    this.draft.card.expMonth = opened.expMonth;
    this.draft.card.expYear = opened.expYear;
  }

  /** What the card's lock becomes on save; null when the user cancelled a prompt. */
  private async cardLock(card: NonNullable<ItemDraft["card"]>): Promise<CardLockChange | null> {
    if (this.wasLocked) {
      if (!this.opened?.secondPassword) {
        return { mode: "keep" };
      }
      if (!this.lockOn) {
        return { mode: "unlock", secondPassword: this.opened.secondPassword };
      }
      if (
        (card.number ?? null) === this.opened.number &&
        card.code === this.opened.code &&
        card.expMonth === this.opened.expMonth &&
        card.expYear === this.opened.expYear
      ) {
        return { mode: "keep" };
      }
      return { mode: "lock", secondPassword: this.opened.secondPassword };
    }
    if (!this.lockOn) {
      return { mode: "none" };
    }
    const picked = await chooseOrCheckSecondPassword(this.core);
    if (!picked) {
      return null;
    }
    return picked.newSecondPassword
      ? { mode: "lock", secondPassword: picked.secondPassword, newSecondPassword: true }
      : { mode: "lock", secondPassword: picked.secondPassword };
  }

  private async save(e?: Event): Promise<void> {
    e?.preventDefault();
    const d = this.draft;
    if (!d || this.busy) {
      return;
    }
    if (!d.name.trim()) {
      this.error = "Enter a name.";
      return;
    }
    if (d.fields.some(isLegacyCardLockField)) {
      this.error = "That field name is reserved for the card lock.";
      return;
    }
    if (
      d.type === "card" &&
      this.lockOn &&
      !d.card?.number?.trim() &&
      !(this.wasLocked && !this.opened)
    ) {
      this.error = "Enter the card number to lock it.";
      return;
    }
    this.busy = true;
    this.error = null;
    try {
      const out: ItemDraft = {
        ...d,
        name: d.name.trim(),
        fields: d.fields.filter((f) => f.name.trim() !== "" || (f.value ?? "") !== ""),
        login:
          d.type === "login" && d.login
            ? { ...d.login, uris: d.login.uris.filter((u) => u.uri.trim() !== "") }
            : null,
        card: null,
        identity: d.type === "identity" ? d.identity : null,
      };
      if (d.type === "card" && d.card) {
        const lock = await this.cardLock(d.card);
        if (!lock) {
          return;
        }
        out.card =
          lock.mode === "keep"
            ? { ...d.card, number: null, code: null, expMonth: null, expYear: null, lock }
            : { ...d.card, lock };
      }
      if (!this.isConnected) {
        return;
      }
      const id = await this.core.save(out);
      if (!this.isConnected) {
        return;
      }
      this.dirty = false;
      toast("Saved");
      if (d.id) {
        goBack(`/item/${id}`);
      } else {
        navigate(`/item/${id}`, true);
      }
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.busy = false;
    }
  }

  override render() {
    const d = this.draft;
    const title = this.itemId
      ? "Edit"
      : `New ${typeNames[d?.type ?? this.newType ?? "login"].toLowerCase()}`;
    const top = html`<header class="bar">
      <button class="icon back" ?disabled=${this.busy} aria-label="Cancel" @click=${this.leave}>
        ${icons.back}
      </button>
      <span class="title">${title}</span>
    </header>`;
    if (!d) {
      return html`${top}
        <div class="scroll"><p class="empty">${this.loadError ?? ""}</p></div>`;
    }
    return html`${top}
      ${this.error ? html`<p class="err pad" role="alert">${this.error}</p>` : nothing}
      <form
        class="scroll edit"
        ?inert=${this.busy}
        @submit=${this.save}
        @input=${this.changed}
        novalidate
      >
        ${
          this.itemId
            ? nothing
            : html`<div class="seg pad" role="radiogroup" aria-label="Type">
                ${DRAFT_TYPES.map(
                  (t) =>
                    html`<button
                      type="button"
                      role="radio"
                      aria-checked=${d.type === t}
                      class=${d.type === t ? "on" : ""}
                      @click=${() => (this.draft = withType(d, t))}
                    >
                      ${typeNames[t]}
                    </button>`,
                )}
              </div>`
        }
        <label class="fld"
          ><span>Name</span
          ><input
            .value=${d.name}
            autocomplete="off"
            @input=${(e: Event) => {
              this.nameEdited = true;
              d.name = (e.target as HTMLInputElement).value;
            }}
        /></label>
        ${d.type === "login" ? this.loginForm(d) : nothing}
        ${d.type === "card" ? this.cardForm(d) : nothing}
        ${d.type === "identity" ? this.identityForm(d) : nothing}
        <label class="fld"
          ><span>Notes</span
          ><textarea
            rows=${d.type === "note" ? 8 : 3}
            .value=${d.notes ?? ""}
            @input=${(e: Event) => (d.notes = orNull((e.target as HTMLTextAreaElement).value))}
          ></textarea>
        </label>
        <div class="two">
          <label class="fld"
            ><span>Folder</span
            ><select aria-label="Item folder" @change=${this.onFolder}>
              <option value="" ?selected=${!d.folderId}>No folder</option>
              ${this.core.folders().map((f) => html`<option value=${f.id} ?selected=${d.folderId === f.id}>${f.name}</option>`)}
              <option value=${NEW_FOLDER}>New folder…</option>
            </select></label
          >
          <label class="sw-row"
            ><span>Favourite</span
            ><input
              type="checkbox"
              class="sw"
              .checked=${d.favorite}
              @change=${(e: Event) => (d.favorite = (e.target as HTMLInputElement).checked)}
          /></label>
        </div>
        ${this.fieldsForm(d)}
        <div class="savebar">
          <button class="btn pri wide" ?disabled=${this.busy}>
            ${this.busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>`;
  }

  private loginForm(d: ItemDraft) {
    const l = d.login!;
    return html`${this.text(l, "username", "Username", { autocomplete: "off" })}
      <label class="fld"
        ><span>Password</span>
        <span class="with-acts">
          <input
            type=${this.showPassword ? "text" : "password"}
            class="mono"
            autocomplete="new-password"
            autocapitalize="off"
            spellcheck="false"
            .value=${l.password ?? ""}
            @input=${(e: Event) => (l.password = orNull((e.target as HTMLInputElement).value))}
          />
          <button
            type="button"
            class="icon"
            aria-label=${this.showPassword ? "Hide password" : "Show password"}
            @click=${() => (this.showPassword = !this.showPassword)}
          >
            ${this.showPassword ? icons.eyeOff : icons.eye}
          </button>
          <button
            type="button"
            class="icon ${this.generator ? "acc" : ""}"
            aria-label="Generate password"
            aria-expanded=${this.generator}
            @click=${() => (this.generator = !this.generator)}
          >
            ${icons.dice}
          </button>
        </span>
      </label>
      ${
        this.generator
          ? html`<flat-generator
              .core=${this.core}
              @use=${(e: CustomEvent<string>) => {
                l.password = e.detail;
                this.showPassword = true;
                this.generator = false;
                this.changed();
              }}
            ></flat-generator>`
          : nothing
      }
      ${this.text(l, "totp", "Authenticator key", { mono: true })}
      ${l.uris.map(
        (u, i) =>
          html`<label class="fld"
            ><span>Website</span>
            <span class="with-acts">
              <input
                type="url"
                inputmode="url"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                .value=${u.uri}
                @input=${(e: Event) => (u.uri = (e.target as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="icon"
                aria-label="Remove website"
                @click=${() => {
                  l.uris.splice(i, 1);
                  this.changed();
                  this.requestUpdate();
                }}
              >
                ${icons.minus}
              </button>
            </span></label
          >`,
      )}
      <div class="pad">
        <button
          type="button"
          class="link"
          @click=${() => {
            l.uris.push({ uri: "", match: null });
            this.requestUpdate();
          }}
        >
          Add website
        </button>
      </div>`;
  }

  private async suggestCardDetails(d: ItemDraft): Promise<void> {
    const { detectCard } = await import("@bitwarden/common/vault/card-detect");
    // Read the latest input after loading, in case the user typed or left the form.
    if (this.draft !== d || d.type !== "card" || !d.card) {
      return;
    }
    const { brand, issuer } = detectCard(d.card.number);
    if (!this.brandEdited && !this.original?.card?.brand) {
      d.card.brand = brand ?? null;
    }
    if (!this.nameEdited && !this.original?.name) {
      d.name = issuer ?? "";
    }
    this.requestUpdate();
  }

  private cardForm(d: ItemDraft) {
    const c = d.card!;
    const sealed = this.wasLocked && !this.opened;
    const unconfirmed = this.wasLocked && !this.core.hasCardCheck();
    const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
    const month = c.expMonth ? c.expMonth.padStart(2, "0") : "";
    return html`${this.text(c, "cardholderName", "Cardholder name", { autocomplete: "off" })}
      ${
        sealed
          ? html`<div class="fld locked">
              <span>Number, security code and expiry</span>
              <div class="with-acts">
                <span class="lockline"
                  >${icons.lock}
                  Locked${this.original?.card?.locked?.last4 ? ` · ends ${this.original.card.locked.last4}` : ""}</span
                >
                <button
                  type="button"
                  class="btn"
                  ?disabled=${unconfirmed}
                  @click=${this.changeLocked}
                >
                  Change
                </button>
              </div>
            </div>`
          : html`${this.text(c, "number", "Number", {
              mono: true,
              inputmode: "numeric",
              onInput: () => void this.suggestCardDetails(d),
            })}
            ${this.text(c, "code", "Security code", { mono: true, inputmode: "numeric" })}`
      }
      <label class="sw-row pad"
        ><span>Lock number, security code and expiry with second password</span
        ><input
          type="checkbox"
          class="sw"
          .checked=${this.lockOn}
          ?disabled=${unconfirmed}
          @change=${this.onLockSwitch}
      /></label>
      ${unconfirmed ? html`<p class="hint pad">${confirmCardHelp}</p>` : nothing}
      ${
        this.lockOn && !this.wasLocked
          ? html`<p class="hint pad">
              ${
                this.core.hasSecondPassword() && this.core.hasCardCheck()
                  ? "Saving asks for your second password."
                  : "Enter your second password twice when you save."
              }
            </p>`
          : nothing
      }
      ${!this.lockOn && this.wasLocked ? html`<p class="hint pad">Saving removes the second password from these card details.</p>` : nothing}
      <div class="two">
        <label class="fld"
          ><span>Brand</span
          ><select
            @change=${(e: Event) => {
              this.brandEdited = true;
              c.brand = orNull((e.target as HTMLSelectElement).value);
            }}
          >
            <option value="" ?selected=${!c.brand}>—</option>
            ${BRANDS.map((b) => html`<option ?selected=${c.brand === b}>${b}</option>`)}
            ${c.brand && !BRANDS.includes(c.brand) ? html`<option selected>${c.brand}</option>` : nothing}
          </select></label
        >
        ${
          sealed
            ? nothing
            : html`<div class="two tight">
                <label class="fld"
                  ><span>Month</span
                  ><select
                    @change=${(e: Event) => {
                      c.expMonth = orNull((e.target as HTMLSelectElement).value);
                      this.requestUpdate();
                    }}
                  >
                    <option value="" ?selected=${!month}>—</option>
                    ${months.map((m) => html`<option ?selected=${month === m}>${m}</option>`)}
                  </select></label
                >
                ${this.text(c, "expYear", "Year", { inputmode: "numeric", onInput: () => this.requestUpdate() })}
              </div>`
        }
      </div>
      ${
        this.lockOn && !sealed && !canHideExpiry(c.expMonth, c.expYear)
          ? html`<p class="hint pad">
              Only complete expiry dates from 2020 to 2059 are hidden. Other dates are saved as
              entered.
            </p>`
          : nothing
      }`;
  }

  private identityForm(d: ItemDraft) {
    const id = d.identity!;
    return IDENTITY_GROUPS.map(
      (g) =>
        html`<h3 class="sec">${g.label}</h3>
          ${g.fields.map(([key, label]) => this.text(id as unknown as Record<string, unknown>, key, label))}`,
    );
  }

  private fieldsForm(d: ItemDraft) {
    const set = (f: CustomField, patch: Partial<CustomField>) => {
      Object.assign(f, patch);
      this.changed();
      this.requestUpdate();
    };
    return html`<h3 class="sec">Custom fields</h3>
      ${d.fields.map(
        (f, i) =>
          html`<div class="cf">
            ${
              f.type === 3
                ? html`<span class="grow"
                    >${f.name} <span class="mute">· linked, kept as is</span></span
                  >`
                : html`<input
                      class="grow"
                      aria-label="Field name"
                      placeholder="Name"
                      .value=${f.name}
                      @input=${(e: Event) => (f.name = (e.target as HTMLInputElement).value)}
                    />
                    <select
                      aria-label="Field type"
                      @change=${(e: Event) => set(f, { type: Number((e.target as HTMLSelectElement).value) as 0 | 1 | 2, value: (e.target as HTMLSelectElement).value === "2" ? "false" : f.value })}
                    >
                      <option value="0" ?selected=${f.type === 0}>Text</option>
                      <option value="1" ?selected=${f.type === 1}>Hidden</option>
                      <option value="2" ?selected=${f.type === 2}>Yes / no</option>
                    </select>`
            }
            <button
              type="button"
              class="icon"
              ?hidden=${f.type === 3}
              aria-label="Remove field"
              @click=${() => {
                d.fields.splice(i, 1);
                this.changed();
                this.requestUpdate();
              }}
            >
              ${icons.minus}
            </button>
            ${
              f.type === 2
                ? html`<label class="chk cf-val"
                    ><input
                      type="checkbox"
                      .checked=${f.value === "true"}
                      @change=${(e: Event) => set(f, { value: String((e.target as HTMLInputElement).checked) })}
                    />
                    Yes</label
                  >`
                : f.type === 3
                  ? nothing
                  : html`<input
                      class="cf-val ${f.type === 1 ? "mono" : ""}"
                      aria-label="Field value"
                      placeholder="Value"
                      type=${f.type === 1 ? "password" : "text"}
                      autocomplete="off"
                      .value=${f.value ?? ""}
                      @input=${(e: Event) => (f.value = orNull((e.target as HTMLInputElement).value))}
                    />`
            }
          </div>`,
      )}
      <div class="pad">
        <button
          type="button"
          class="link"
          @click=${() => {
            d.fields.push({ name: "", value: null, type: 0 });
            this.requestUpdate();
          }}
        >
          Add field
        </button>
      </div>`;
  }
}
customElements.define("flat-item-edit", FlatItemEdit);
