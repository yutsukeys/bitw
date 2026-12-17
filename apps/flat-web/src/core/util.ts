/**
 * Reads a property whatever its casing. Identity answers in PascalCase, the API and Vaultwarden in
 * camelCase, as BaseResponse.getResponseProperty allows for in the other clients.
 */
export function prop(obj: unknown, name: string): any {
  if (obj == null || typeof obj !== "object") {
    return undefined;
  }
  const record = obj as Record<string, unknown>;
  if (name in record) {
    return record[name];
  }
  const pascal = name.charAt(0).toUpperCase() + name.slice(1);
  if (pascal in record) {
    return record[pascal];
  }
  const camel = name.charAt(0).toLowerCase() + name.slice(1);
  if (camel in record) {
    return record[camel];
  }
  const lower = name.toLowerCase();
  const key = Object.keys(record).find((k) => k.toLowerCase() === lower);
  return key == null ? undefined : record[key];
}

export interface AccessTokenClaims {
  sub: string | null;
  exp: number | null;
  clientId: string | null;
  email: string | null;
}

/** The claims this app needs from a JWT access token. The signature is the server's business. */
export function decodeAccessToken(token: string): AccessTokenClaims {
  try {
    const part = token.split(".")[1];
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    return {
      sub: typeof claims.sub === "string" ? claims.sub : null,
      exp: typeof claims.exp === "number" ? claims.exp : null,
      clientId: typeof claims.client_id === "string" ? claims.client_id : null,
      email: typeof claims.email === "string" ? claims.email : null,
    };
  } catch {
    return { sub: null, exp: null, clientId: null, email: null };
  }
}

export function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** The salt Bitwarden derives the master key with (MasterPasswordService.emailToSalt). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function randomId(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function emptyToNull(value: string | null | undefined): string | null {
  return value == null || value === "" ? null : value;
}
