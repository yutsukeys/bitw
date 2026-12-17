import { html, nothing } from "lit";

import type { LoginResult, ServerId, TwoFactorMethod, VaultCore } from "../core/types";

import { errorText, Light, serverLabel, toast } from "./base";

type Step =
  | { kind: "credentials" }
  | {
      kind: "twoFactor";
      methods: TwoFactorMethod[];
      method: TwoFactorMethod;
      emailHint?: string;
      otherMethodsOnly?: boolean;
    }
  | { kind: "newDevice"; emailHint?: string };

export class FlatLogin extends Light {
  static override properties = {
    step: { state: true },
    busy: { state: true },
    error: { state: true },
    server: { state: true },
  };
  declare core: VaultCore;
  declare step: Step;
  declare busy: boolean;
  declare error: string | null;
  declare server: ServerId;
  private email = "";

  constructor() {
    super();
    this.step = { kind: "credentials" };
    this.busy = false;
    this.error = null;
    this.server = "us";
  }

  private async run(action: () => Promise<LoginResult>): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.error = null;
    try {
      this.apply(await action());
    } catch (e) {
      this.error = errorText(e);
    } finally {
      this.busy = false;
    }
  }

  private apply(r: LoginResult): void {
    switch (r.kind) {
      case "ok":
        return;
      case "error":
        this.error = r.message;
        return;
      case "twoFactor":
        this.step = {
          kind: "twoFactor",
          methods: r.methods,
          method: r.methods[0] ?? "authenticator",
          emailHint: r.emailHint,
          otherMethodsOnly: r.otherMethodsOnly,
        };
        this.clearCode();
        return;
      case "newDeviceCode":
        this.step = { kind: "newDevice", emailHint: r.emailHint };
        this.clearCode();
        return;
    }
  }

  private clearCode(): void {
    const code = this.querySelector<HTMLInputElement>("input[name=code]");
    if (code) {
      code.value = "";
    }
  }

  private onCredentials(e: SubmitEvent): void {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    this.email = String(f.get("email") ?? "").trim();
    const pw = String(f.get("password") ?? "");
    if (!this.email || !pw) {
      this.error = "Enter your email and master password.";
      return;
    }
    void this.run(() => this.core.login(this.server, this.email, pw));
  }

  private onCode(e: SubmitEvent): void {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const code = String(f.get("code") ?? "").replace(/\s+/g, "");
    if (!code) {
      this.error = "Enter the code.";
      return;
    }
    const step = this.step;
    if (step.kind === "twoFactor") {
      void this.run(() => this.core.submitTwoFactor(step.method, code, f.get("remember") === "on"));
    } else {
      void this.run(() => this.core.submitNewDeviceCode(code));
    }
  }

  private async send(action: () => Promise<void>, done: string): Promise<void> {
    this.error = null;
    try {
      await action();
      toast(done);
    } catch (e) {
      this.error = errorText(e);
    }
  }

  private cancel(): void {
    this.core.cancelLogin();
    this.step = { kind: "credentials" };
    this.error = null;
  }

  private pickMethod(method: TwoFactorMethod): void {
    if (this.step.kind === "twoFactor") {
      this.clearCode();
      this.step = { ...this.step, method };
      this.error = null;
      if (method === "email") {
        void this.send(() => this.core.sendTwoFactorEmail(), "Code sent");
      }
    }
  }

  override render() {
    return html`<div class="auth">
      <h1>Vault</h1>
      ${this.step.kind === "credentials" ? this.renderCredentials() : this.renderCode()}
    </div>`;
  }

  private renderCredentials() {
    return html`<form @submit=${this.onCredentials} novalidate>
      <label class="fld"
        ><span>Server</span>
        <select
          name="server"
          ?disabled=${this.busy}
          @change=${(event: Event) => {
            const id = (event.target as HTMLSelectElement).value;
            const option = this.core.servers.find((s) => s.id === id);
            if (option) {
              this.server = option.id;
            }
          }}
        >
          ${this.core.servers.map((s) => html`<option value=${s.id} ?selected=${s.id === this.server}>${s.label}</option>`)}
        </select>
      </label>
      <label class="fld"
        ><span>Email</span
        ><input
          name="email"
          type="email"
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
          .value=${this.email}
      /></label>
      <label class="fld"
        ><span>Master password</span
        ><input name="password" type="password" autocomplete="current-password"
      /></label>
      ${this.error ? html`<p class="err" role="alert">${this.error}</p>` : nothing}
      <button class="btn pri wide" ?disabled=${this.busy}>
        ${this.busy ? "Logging in…" : "Log in"}
      </button>
    </form>`;
  }

  private renderCode() {
    const step = this.step;
    if (step.kind === "credentials") {
      return nothing;
    }
    const where = serverLabel(this.core, this.server);
    let title: string;
    let hint: string;
    let extra: unknown = nothing;
    if (step.kind === "twoFactor") {
      if (step.methods.length === 0) {
        return html`<p>${this.email} · ${where}</p>
          <p class="err">
            This account's two-step login uses a method this app can't do (such as a security key or
            Duo). Add an authenticator app or email as a second method in the web vault.
          </p>
          <button class="btn wide" @click=${this.cancel}>Back</button>`;
      }
      title = step.method === "email" ? "Email code" : "Authenticator code";
      hint =
        step.method === "email"
          ? `Enter the code sent to ${step.emailHint ?? "your email"}.`
          : "Enter the 6-digit code from your authenticator app.";
      extra = html`<label class="chk"
          ><input type="checkbox" name="remember" /> Remember this device</label
        >
        <div class="links">
          ${
            step.methods.length > 1
              ? step.methods
                  .filter((m) => m !== step.method)
                  .map(
                    (m) =>
                      html`<button type="button" class="link" @click=${() => this.pickMethod(m)}>
                        Use ${m === "email" ? "email" : "authenticator app"}
                      </button>`,
                  )
              : nothing
          }
          ${
            step.method === "email"
              ? html`<button
                  type="button"
                  class="link"
                  @click=${() => this.send(() => this.core.sendTwoFactorEmail(), "Code sent")}
                >
                  Send code again
                </button>`
              : nothing
          }
        </div>`;
    } else {
      title = "New device";
      hint = `The server emailed a code to ${step.emailHint ?? this.email} because it hasn't seen this device before.`;
      extra = html`<div class="links">
        <button
          type="button"
          class="link"
          @click=${() => this.send(() => this.core.resendNewDeviceCode(), "Code sent")}
        >
          Send code again
        </button>
      </div>`;
    }
    return html`<form @submit=${this.onCode} novalidate>
      <p class="mute">${this.email} · ${where}</p>
      <h2>${title}</h2>
      <p>${hint}</p>
      <label class="fld"
        ><span>Code</span
        ><input
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          autocapitalize="off"
          spellcheck="false"
      /></label>
      ${extra} ${this.error ? html`<p class="err" role="alert">${this.error}</p>` : nothing}
      <button class="btn pri wide" ?disabled=${this.busy}>
        ${this.busy ? "Checking…" : "Continue"}
      </button>
      <button type="button" ?disabled=${this.busy} class="btn wide" @click=${this.cancel}>
        Cancel
      </button>
    </form>`;
  }
}
customElements.define("flat-login", FlatLogin);

export class FlatUnlock extends Light {
  static override properties = { busy: { state: true }, error: { state: true } };
  declare core: VaultCore;
  declare email: string;
  declare server: ServerId;
  declare busy: boolean;
  declare error: string | null;

  constructor() {
    super();
    this.busy = false;
    this.error = null;
  }

  private async onSubmit(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const input = this.querySelector<HTMLInputElement>("input[name=password]")!;
    if (!input.value) {
      this.error = "Enter your master password.";
      return;
    }
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.error = null;
    try {
      if (!(await this.core.unlock(input.value))) {
        this.error = "Wrong master password.";
        input.select();
      }
    } catch (err) {
      this.error = errorText(err);
    } finally {
      this.busy = false;
    }
  }

  private async logout(): Promise<void> {
    try {
      await this.core.logout();
    } catch (err) {
      this.error = errorText(err);
    }
  }

  override render() {
    return html`<div class="auth">
      <h1>Vault</h1>
      <form @submit=${this.onSubmit} novalidate>
        <p class="mute">${this.email} · ${serverLabel(this.core, this.server)}</p>
        <input
          class="hidden-user"
          type="email"
          autocomplete="username"
          .value=${this.email}
          readonly
          tabindex="-1"
          aria-hidden="true"
        />
        <label class="fld"
          ><span>Master password</span
          ><input name="password" type="password" autocomplete="current-password"
        /></label>
        ${this.error ? html`<p class="err" role="alert">${this.error}</p>` : nothing}
        <button class="btn pri wide" ?disabled=${this.busy}>
          ${this.busy ? "Unlocking…" : "Unlock"}
        </button>
        <button type="button" ?disabled=${this.busy} class="btn wide" @click=${this.logout}>
          Log out
        </button>
      </form>
    </div>`;
  }
}
customElements.define("flat-unlock", FlatUnlock);
