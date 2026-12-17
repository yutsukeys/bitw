import { html } from "lit";

import type { GeneratorOptions, VaultCore } from "../core/types";

import { copyText, Light } from "./base";
import { icons } from "./icons";

const OPTIONS_KEY = "flat.generator";
const DEFAULTS: GeneratorOptions = {
  length: 20,
  uppercase: true,
  lowercase: true,
  numbers: true,
  special: false,
};

function readOptions(): GeneratorOptions {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Password generator shown under a password input; "Use" fires a `use` event with the value. */
export class FlatGenerator extends Light {
  static override properties = { options: { state: true }, value: { state: true } };
  declare core: VaultCore;
  declare options: GeneratorOptions;
  declare value: string;

  constructor() {
    super();
    this.options = readOptions();
    this.value = "";
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.regenerate();
  }

  private regenerate(): void {
    this.value = this.core.generatePassword(this.options);
  }

  private set(patch: Partial<GeneratorOptions>): void {
    const next = { ...this.options, ...patch };
    // At least one character set stays on.
    if (!next.uppercase && !next.lowercase && !next.numbers && !next.special) {
      return;
    }
    this.options = next;
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
    } catch {
      // Not remembered; fine.
    }
    this.regenerate();
  }

  override render() {
    const o = this.options;
    const single = [o.uppercase, o.lowercase, o.numbers, o.special].filter(Boolean).length === 1;
    const box = (key: "uppercase" | "lowercase" | "numbers" | "special", label: string) =>
      html`<label class="chk"
        ><input
          type="checkbox"
          ?disabled=${single && o[key]}
          .checked=${o[key]}
          @change=${(e: Event) => this.set({ [key]: (e.target as HTMLInputElement).checked })}
        />
        ${label}</label
      >`;
    return html`<div class="gen">
      <div class="gen-out">
        <span class="mono">${this.value}</span>
        <button type="button" class="icon" aria-label="New password" @click=${this.regenerate}>
          ${icons.sync}
        </button>
        <button
          type="button"
          class="icon"
          aria-label="Copy password"
          @click=${() => copyText(this.value, "Password copied")}
        >
          ${icons.copy}
        </button>
      </div>
      <label class="gen-len"
        ><span>Length ${o.length}</span
        ><input
          type="range"
          min="8"
          max="64"
          .value=${String(o.length)}
          @input=${(e: Event) => this.set({ length: Number((e.target as HTMLInputElement).value) })}
      /></label>
      <div class="gen-sets">
        ${box("uppercase", "A-Z")} ${box("lowercase", "a-z")} ${box("numbers", "0-9")}
        ${box("special", "!@#$")}
      </div>
      <button
        type="button"
        class="btn pri"
        @click=${() => this.dispatchEvent(new CustomEvent("use", { detail: this.value }))}
      >
        Use this password
      </button>
    </div>`;
  }
}
customElements.define("flat-generator", FlatGenerator);
