import { html, nothing } from "lit";

import { Light } from "./base";

export interface PromptField {
  name: string;
  label: string;
  type?: "password" | "text";
  autocomplete?: string;
  inputmode?: "numeric" | "text";
}

export interface PromptOptions {
  title: string;
  message?: string;
  /** No fields = a confirmation. */
  fields?: PromptField[];
  choices?: { id: string; label: string; checked: boolean }[];
  confirmLabel?: string;
  danger?: boolean;
  /**
   * Called synchronously from the submit gesture, so it may start a clipboard write.
   * Resolve to an error message to keep the dialog open, or null when done.
   */
  submit?: (
    values: Record<string, string>,
    signal: AbortSignal,
    selected: string[],
  ) => Promise<string | null> | string | null;
}

/** One modal at a time: password prompts and confirmations. */
export class FlatPrompt extends Light {
  static override properties = {
    opts: { state: true },
    error: { state: true },
    busy: { state: true },
  };
  declare opts: PromptOptions | null;
  declare error: string | null;
  declare busy: boolean;
  private lifetime = new AbortController();
  private previousFocus: HTMLElement | null = null;
  private resolve: ((ok: boolean) => void) | null = null;

  constructor() {
    super();
    this.opts = null;
    this.error = null;
    this.busy = false;
  }

  open(opts: PromptOptions): Promise<boolean> {
    this.finish(false);
    this.lifetime = new AbortController();
    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.querySelector("flat-app")?.setAttribute("inert", "");
    this.opts = opts;
    this.error = null;
    this.busy = false;
    // Render and focus inside the tap that opened the dialog: iOS only raises the keyboard then.
    this.performUpdate();
    this.querySelector<HTMLElement>("input, button")?.focus();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  /** Closes whatever is open as cancelled (used when the vault locks). */
  cancel(): void {
    this.finish(false);
  }

  private finish(ok: boolean): void {
    if (!ok) {
      this.lifetime.abort();
    }
    const resolve = this.resolve;
    this.resolve = null;
    this.opts = null;
    document.querySelector("flat-app")?.removeAttribute("inert");
    this.previousFocus?.focus({ preventScroll: true });
    this.previousFocus = null;
    // Drop typed secrets with the dialog.
    this.querySelectorAll("input").forEach((i) => (i.value = ""));
    resolve?.(ok);
  }

  private onSubmit(e: Event): void {
    e.preventDefault();
    if (!this.opts || this.busy) {
      return;
    }
    const values: Record<string, string> = {};
    for (const input of this.querySelectorAll<HTMLInputElement>("input[name]")) {
      values[input.name] = input.value;
    }
    const selected = Array.from(
      this.querySelectorAll<HTMLInputElement>("input[type=checkbox]:checked"),
      (input) => input.value,
    );
    const result = this.opts.submit?.(values, this.lifetime.signal, selected) ?? null;
    if (typeof result === "string") {
      this.error = result;
      return;
    }
    if (result === null) {
      this.finish(true);
      return;
    }
    this.busy = true;
    const opts = this.opts;
    result.then(
      (error) => this.settle(opts, error),
      () => this.settle(opts, "Something went wrong."),
    );
  }

  private settle(opts: PromptOptions, error: string | null): void {
    if (this.opts !== opts) {
      return;
    }
    this.busy = false;
    if (error) {
      this.error = error;
      const first = this.querySelector<HTMLInputElement>("input");
      first?.select();
      return;
    }
    this.finish(true);
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.busy && e.key === "Escape") {
      this.finish(false);
    }
  }

  override render() {
    const o = this.opts;
    if (!o) {
      return nothing;
    }
    return html`<div class="scrim" @click=${() => !this.busy && this.finish(false)}></div>
      <form
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-label=${o.title}
        @submit=${this.onSubmit}
        @keydown=${this.onKey}
      >
        <h2>${o.title}</h2>
        ${o.message ? html`<p class="mute">${o.message}</p>` : nothing}
        ${(o.fields ?? []).map(
          (f) =>
            html`<label class="fld"
              ><span>${f.label}</span
              ><input
                ?readonly=${this.busy}
                name=${f.name}
                type=${f.type ?? "password"}
                autocomplete=${f.autocomplete ?? "off"}
                inputmode=${f.inputmode ?? "text"}
                autocapitalize="off"
                spellcheck="false"
                @input=${() => (this.error = null)}
            /></label>`,
        )}
        ${
          o.choices
            ? html`<div class="prompt-choices" role="group" aria-label="Cards to update">
                ${o.choices.map(
                  (choice) =>
                    html`<label>
                      <input
                        type="checkbox"
                        value=${choice.id}
                        .checked=${choice.checked}
                        ?disabled=${this.busy}
                      />
                      <span class="grow">${choice.label}</span>
                    </label>`,
                )}
              </div>`
            : nothing
        }
        ${this.error ? html`<p class="err" role="alert">${this.error}</p>` : nothing}
        <div class="acts">
          <button
            type="button"
            class="btn"
            ?disabled=${this.busy}
            @click=${() => !this.busy && this.finish(false)}
          >
            Cancel
          </button>
          <button type="submit" class="btn ${o.danger ? "danger" : "pri"}" ?disabled=${this.busy}>
            ${this.busy ? "…" : (o.confirmLabel ?? "OK")}
          </button>
        </div>
      </form>`;
  }
}
customElements.define("flat-prompt", FlatPrompt);

let instance: FlatPrompt | null = null;
function prompt(): FlatPrompt {
  if (!instance) {
    instance = document.createElement("flat-prompt") as FlatPrompt;
    document.body.append(instance);
  }
  return instance;
}

export function openPrompt(opts: PromptOptions): Promise<boolean> {
  return prompt().open(opts);
}

export function cancelPrompt(): void {
  instance?.cancel();
}

export function confirmAction(
  title: string,
  message: string,
  confirmLabel: string,
  danger = true,
): Promise<boolean> {
  return openPrompt({ title, message, confirmLabel, danger });
}
