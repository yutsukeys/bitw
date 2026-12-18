import type { CardSecrets } from "./second-password";

/**
 * The contract between the PWA's core (server, crypto, storage; `src/core/`) and its UI (`src/ui/`).
 * The UI only ever talks to a `VaultCore`; it never sees keys, tokens or encrypted data.
 */

/** The servers the PWA can sign in to. Each is reached through this site's own proxy. */
export type ServerId = "us" | "eu" | "vw";

export interface ServerOption {
  id: ServerId;
  /** What the user picks from, e.g. "bitwarden.com". */
  label: string;
}

export type AuthState =
  | { status: "loggedOut" }
  | { status: "locked"; email: string; server: ServerId }
  | { status: "unlocked"; email: string; server: ServerId };

/** Two-step login methods the PWA supports. */
export type TwoFactorMethod = "authenticator" | "email";

export type LoginResult =
  | { kind: "ok" }
  /** The account asks for a second step; `methods` are the ones this PWA can do, best first. */
  | {
      kind: "twoFactor";
      methods: TwoFactorMethod[];
      emailHint?: string;
      otherMethodsOnly?: boolean;
    }
  /** The server emailed a code because this device is new to it. */
  | { kind: "newDeviceCode"; emailHint?: string }
  | { kind: "error"; message: string };

export type ItemType = "login" | "card" | "identity" | "note" | "sshKey" | "other";

/** One row of the vault list. Everything here is safe to keep on screen. */
export interface ItemSummary {
  id: string;
  type: ItemType;
  name: string;
  /** Username, "Visa, *1234", identity name… as the extension shows it. */
  subtitle: string;
  favorite: boolean;
  folderId: string | null;
  /** Set for organisation items, which the PWA shows read-only. */
  organizationName: string | null;
  deleted: boolean;
  hasTotp: boolean;
  hasPasskey: boolean;
  /** A card whose number, expiry and security code need the second password. */
  cardLocked: boolean;
  /** Favicon URL through this site's proxy, or null. */
  iconUrl: string | null;
  /** ISO date. */
  revisionDate: string;
}

export interface Folder {
  id: string;
  name: string;
}

export interface UriEntry {
  uri: string;
  /** Bitwarden match detection value, kept as is. */
  match: number | null;
}

export interface CustomField {
  name: string;
  value: string | null;
  /** 0 text, 1 hidden, 2 boolean, 3 linked (shown read-only). */
  type: 0 | 1 | 2 | 3;
}

export interface LoginDetail {
  username: string | null;
  password: string | null;
  totp: string | null;
  uris: UriEntry[];
  hasPasskey: boolean;
}

export interface CardDetail {
  cardholderName: string | null;
  brand: string | null;
  expMonth: string | null;
  expYear: string | null;
  /** Null on a locked card: use `VaultCore.revealCard`. */
  number: string | null;
  /** Null on a locked card: use `VaultCore.revealCard`. */
  code: string | null;
  /** All four secret fields above are null until reveal. */
  locked: { last4: string; legacy: boolean } | null;
}

export interface IdentityDetail {
  title: string | null;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  username: string | null;
  address1: string | null;
  address2: string | null;
  address3: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  ssn: string | null;
  passportNumber: string | null;
  licenseNumber: string | null;
}

export interface SshKeyDetail {
  privateKey: string | null;
  publicKey: string | null;
  fingerprint: string | null;
}

/** One decrypted item, for the item view and as the starting point of an edit. */
export interface ItemDetail {
  /** Header only. The editor uses the original name. */
  displayName?: string;
  id: string;
  type: ItemType;
  name: string;
  notes: string | null;
  favorite: boolean;
  folderId: string | null;
  organizationName: string | null;
  /** False for organisation items and anything else this PWA must not change. */
  editable: boolean;
  /** The item asks for the master password before its secrets are shown (Bitwarden "re-prompt"). */
  reprompt: boolean;
  deleted: boolean;
  revisionDate: string;
  creationDate: string | null;
  /** Without the second-password envelope, which is never exposed as a field. */
  fields: CustomField[];
  login: LoginDetail | null;
  card: CardDetail | null;
  identity: IdentityDetail | null;
  sshKey: SshKeyDetail | null;
  /** Old passwords of a login, newest first. */
  passwordHistory: { password: string; lastUsedDate: string }[];
}

/**
 * What the second-password lock of a card should become when a card is saved.
 * - keep: a locked card whose secrets were not changed. Preserve the stored fields exactly.
 * - lock: lock (or re-lock) using a supplied password or the remembered key.
 *   Setting a password requires two entries on this device.
 * - unlock: remove the lock; the secrets in the draft are stored as ordinary fields.
 * - none: an ordinary card.
 */
export type CardLockChange =
  | { mode: "none" }
  | { mode: "keep" }
  | { mode: "lock"; secondPassword: string; newSecondPassword: true }
  | { mode: "lock" | "unlock"; secondPassword?: string; newSecondPassword?: false };

/** An item being created (id null) or edited. Same shapes as ItemDetail. */
export interface ItemDraft {
  id: string | null;
  type: Exclude<ItemType, "other" | "sshKey">;
  name: string;
  notes: string | null;
  favorite: boolean;
  folderId: string | null;
  fields: CustomField[];
  login: Omit<LoginDetail, "hasPasskey"> | null;
  card: (Omit<CardDetail, "locked"> & { lock: CardLockChange }) | null;
  identity: IdentityDetail | null;
}

export interface RevealedCard extends CardSecrets {
  revisionDate: string;
  /** The UI only retains this action until the user checks the values or leaves the view. */
  confirm?: () => Promise<void>;
  migrationPending?: boolean;
}

export type SecondPasswordCheck = "ok" | "wrong";

export interface GeneratorOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  special: boolean;
}

export interface Settings {
  /** Minutes in the background before the vault locks; 0 = lock as soon as the app is hidden. */
  autoLockMinutes: number;
  /** Idle minutes since last use. Zero prompts every time. */
  rememberSecondPassword: 0 | 1 | 5 | 15 | "untilLock";
}

/** Thrown (as `Error` subclasses or with these `name`s) by core calls the UI should explain. */
export type CoreErrorName =
  | "Offline"
  | "SessionExpired"
  | "ServerError"
  | "NotEditable"
  | "SecondPasswordUnconfirmed"
  | "SecondPasswordWrong"
  | "InvalidCard";

export interface VaultCore {
  readonly servers: ServerOption[];
  readonly version: string;

  /** Restores the saved session (or none) and loads the SDK. Call once at start. */
  start(): Promise<void>;
  state(): AuthState;
  /** Called after every state change; returns an unsubscribe function. */
  onState(listener: (state: AuthState) => void): () => void;

  login(server: ServerId, email: string, masterPassword: string): Promise<LoginResult>;
  /** Continue a login that returned `twoFactor`. */
  submitTwoFactor(method: TwoFactorMethod, code: string, remember: boolean): Promise<LoginResult>;
  /** Ask the server to email a two-step login code. */
  sendTwoFactorEmail(): Promise<void>;
  /** Continue a login that returned `newDeviceCode`. */
  submitNewDeviceCode(code: string): Promise<LoginResult>;
  resendNewDeviceCode(): Promise<void>;
  /** Abandon a login in progress. */
  cancelLogin(): void;

  /** False for a wrong master password. Works offline from the saved vault. */
  unlock(masterPassword: string): Promise<boolean>;
  /** For items with re-prompt: checks the master password without changing the lock state. */
  verifyMasterPassword(masterPassword: string): Promise<boolean>;
  lock(): void;
  logout(): Promise<void>;

  /** Downloads the vault. Throws `Offline` without a connection (the saved vault stays usable). */
  sync(): Promise<void>;
  lastSync(): Date | null;
  /** Called whenever the list or folders change (sync, save, delete…). */
  onVaultChange(listener: () => void): () => void;

  /** All items, including deleted ones (`deleted: true`), sorted by name. */
  items(): ItemSummary[];
  folders(): Folder[];
  item(id: string): Promise<ItemDetail>;
  /** Current TOTP code of a login; `remaining` seconds in the period. */
  totp(id: string): Promise<{ code: string; period: number; remaining: number } | null>;

  /** Creates or updates; returns the item id. Throws on a wrong second password (`SecondPasswordWrong`). */
  save(draft: ItemDraft): Promise<string>;
  trash(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  deletePermanently(id: string): Promise<void>;
  createFolder(name: string): Promise<Folder>;

  /** A subsequent lock needs only one entry when this device can check it. */
  hasSecondPassword(): boolean;
  hasCardCheck(): boolean;
  cardCheckStale(): boolean;
  /** Changes only this device's interpretation of the stored fields. */
  setCardLocked(id: string, locked: boolean): Promise<void>;
  secondPasswordRemembered(): boolean;
  forgetSecondPassword(): void;
  onSecondPasswordForgotten(listener: () => void): () => void;
  touchSecondPassword(): void;
  revealCard(id: string, secondPassword?: string): Promise<RevealedCard | null>;
  checkSecondPassword(secondPassword: string): Promise<SecondPasswordCheck>;
  changeSecondPassword(
    oldPassword: string,
    newPassword: string,
    ids: readonly string[],
  ): Promise<{ changed: number; failed: number }>;
  lastSecondPasswordChange(): Date | null;
  undoLastSecondPasswordChange(currentPassword: string, previousPassword: string): Promise<void>;

  generatePassword(options: GeneratorOptions): string;

  settings(): Settings;
  updateSettings(settings: Partial<Settings>): Promise<void>;
}
