/**
 * Password login against Bitwarden's identity server. The SDK's own login has no two-step or
 * new-device path, so this sends the token request itself, as the extension's ApiService does.
 */
import type { Kdf } from "@bitwarden/sdk-internal";

import { CoreError } from "./errors";
import { CLIENT_ID, DEVICE_NAME, DEVICE_TYPE, errorMessage, type ServerApi } from "./http";
import { kdfFrom } from "./keys";
import type { Sdk } from "./sdk";
import type { TwoFactorMethod } from "./types";
import { normalizeEmail, prop, toBase64, utf8 } from "./util";

// Identity's message for a new-device challenge (ApiService.NEW_DEVICE_VERIFICATION_REQUIRED_MESSAGE).
const NEW_DEVICE_MESSAGE = "new device verification required";

export const TwoFactorProvider = Object.freeze({
  Authenticator: 0,
  Email: 1,
  Remember: 5,
} as const);

export interface Prelogin {
  kdf: Kdf;
  salt: string;
}

export async function prelogin(api: ServerApi, email: string): Promise<Prelogin> {
  let res = await api.identity("/accounts/prelogin/password", { email });
  if (res.status === 404 || res.status === 405) {
    // Older servers only have the legacy endpoint.
    res = await api.identity("/accounts/prelogin", { email });
  }
  if (res.status !== 200) {
    throw new CoreError("ServerError", errorMessage(res.body, res.status));
  }
  const kdf = kdfFrom(prop(res.body, "kdfSettings")) ?? kdfFrom(res.body);
  if (kdf == null) {
    throw new CoreError("ServerError", "The server sent no usable KDF settings");
  }
  const salt = prop(res.body, "salt");
  return { kdf, salt: typeof salt === "string" && salt !== "" ? salt : normalizeEmail(email) };
}

/**
 * The server authentication hash: one PBKDF2-SHA256 iteration over the master key with the password
 * as salt (MasterPasswordService). The master key itself comes from the SDK.
 */
export async function masterPasswordHash(
  sdk: Sdk,
  password: string,
  salt: string,
  kdf: Kdf,
): Promise<string> {
  const passwordBytes = utf8(password);
  const masterKey = new Uint8Array(32);
  try {
    const derived = sdk.PureCrypto.derive_kdf_material(passwordBytes, utf8(salt), kdf);
    masterKey.set(derived);
    derived.fill(0);
    const key = await crypto.subtle.importKey("raw", masterKey, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: passwordBytes, iterations: 1, hash: "SHA-256" },
      key,
      256,
    );
    const hash = new Uint8Array(bits);
    const encoded = toBase64(hash);
    hash.fill(0);
    return encoded;
  } finally {
    passwordBytes.fill(0);
    masterKey.fill(0);
  }
}

export type TokenOutcome =
  | { kind: "ok"; body: unknown }
  | { kind: "twoFactor"; methods: TwoFactorMethod[]; emailHint?: string; otherMethodsOnly: boolean }
  | { kind: "newDevice" }
  | { kind: "error"; message: string };

export interface PasswordGrant {
  email: string;
  hash: string;
  twoFactor?: { provider: number; token: string; remember: boolean };
  newDeviceOtp?: string;
}

export async function requestToken(api: ServerApi, grant: PasswordGrant): Promise<TokenOutcome> {
  const form: Record<string, string> = {
    scope: "api offline_access",
    client_id: CLIENT_ID,
    deviceType: String(DEVICE_TYPE),
    deviceIdentifier: api.deviceId,
    deviceName: DEVICE_NAME,
    grant_type: "password",
    username: grant.email,
    password: grant.hash,
  };
  if (grant.twoFactor != null) {
    form.twoFactorToken = grant.twoFactor.token;
    form.twoFactorProvider = String(grant.twoFactor.provider);
    form.twoFactorRemember = grant.twoFactor.remember ? "1" : "0";
  }
  if (grant.newDeviceOtp != null) {
    form.newDeviceOtp = grant.newDeviceOtp;
  }
  const res = await api.postToken(form);
  return readTokenResponse(res.status, res.body);
}

export function readTokenResponse(status: number, body: unknown): TokenOutcome {
  if (status === 200 && typeof prop(body, "access_token") === "string") {
    return { kind: "ok", body };
  }
  const providers = prop(body, "TwoFactorProviders2");
  if (status === 400 && providers != null && Object.keys(providers).length > 0) {
    const methods: TwoFactorMethod[] = [];
    if (String(TwoFactorProvider.Authenticator) in providers) {
      methods.push("authenticator");
    }
    let emailHint: string | undefined;
    if (String(TwoFactorProvider.Email) in providers) {
      methods.push("email");
      const hint = prop(providers[String(TwoFactorProvider.Email)], "email");
      emailHint = typeof hint === "string" ? hint : undefined;
    }
    return { kind: "twoFactor", methods, emailHint, otherMethodsOnly: methods.length === 0 };
  }
  const message = prop(prop(body, "errorModel"), "message");
  if (
    status === 400 &&
    typeof message === "string" &&
    message.toLowerCase() === NEW_DEVICE_MESSAGE
  ) {
    return { kind: "newDevice" };
  }
  if (status === 400 && prop(body, "SsoOrganizationIdentifier") != null) {
    return {
      kind: "error",
      message: "This account must log in with SSO, which this app does not support",
    };
  }
  return { kind: "error", message: errorMessage(body, status) };
}
