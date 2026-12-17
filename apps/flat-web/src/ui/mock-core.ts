/**
 * An in-memory VaultCore with made-up data, for building and checking the UI without a server
 * (open the app with ?mock=1).
 *
 * Query options: state=loggedOut|locked|unlocked (default locked), nosecond (no locked cards yet,
 * so locking one sets a second password), offline (sync fails), delay=<ms> (default 250).
 * Passwords: master "password", second "secret12"; any two-step or new-device code "123456".
 * Emails containing "2fa", "newdevice" or "fido" walk the matching login steps.
 */
import type { CardView } from "@bitwarden/sdk-internal";

import { CardKeyMemory, defaultSettings, rememberDuration } from "../core/card-key-memory";
import {
  buildCard,
  cardFingerprint,
  cardsChanged,
  checkAfterSync,
  checkAfterWrite,
  checkedKey,
  openSecrets,
  requireCardCheck,
  sealSecrets,
  storedSecrets,
  type CardVerification,
  type Fingerprints,
} from "../core/card-lock";
import { cardFrom } from "../core/mapping";
import { loadSdk } from "../core/sdk";
import { cardLockCheck } from "../core/second-password";
import type {
  AuthState,
  CoreErrorName,
  Folder,
  GeneratorOptions,
  ItemDetail,
  ItemDraft,
  ItemSummary,
  LoginResult,
  SecondPasswordCheck,
  ServerId,
  ServerOption,
  Settings,
  TwoFactorMethod,
  VaultCore,
} from "../core/types";

const MASTER = "password";
const SECOND = "secret12";
const CODE = "123456";

class MockError extends Error {
  constructor(name: CoreErrorName, message?: string) {
    super(message ?? name);
    this.name = name;
  }
}

const day = 86_400_000;
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString();

function favicon(letter: string, color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color}"/><text x="16" y="22" font-family="Arial" font-size="17" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function base(
  id: string,
  type: ItemDetail["type"],
  name: string,
  extra: Partial<ItemDetail>,
): ItemDetail {
  return {
    id,
    type,
    name,
    notes: null,
    favorite: false,
    folderId: null,
    organizationName: null,
    editable: true,
    reprompt: false,
    deleted: false,
    revisionDate: iso(3),
    creationDate: iso(400),
    fields: [],
    login: null,
    card: null,
    identity: null,
    sshKey: null,
    passwordHistory: [],
    ...extra,
  };
}

function login(
  username: string | null,
  password: string | null,
  uris: string[],
  totp: string | null = null,
  hasPasskey = false,
) {
  return { username, password, totp, uris: uris.map((uri) => ({ uri, match: null })), hasPasskey };
}

function card(
  holder: string,
  brand: string | null,
  number: string | null,
  month: string,
  year: string,
  code: string | null,
) {
  return {
    cardholderName: holder,
    brand,
    number,
    code,
    expMonth: month,
    expYear: year,
    locked: null,
  };
}

const emptyIdentity = {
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

function sampleItems(): ItemDetail[] {
  return [
    base("github", "login", "GitHub", {
      favorite: true,
      folderId: "work",
      login: login(
        "yuki-dev",
        "c0rrect-Horse-battery",
        ["https://github.com/login"],
        "JBSWY3DPEHPK3PXP",
      ),
      notes: "Org owner account. Recovery codes are in the Recovery codes note.",
      fields: [
        { name: "Recovery email", value: "dev-recovery@example.com", type: 0 },
        { name: "Account PIN", value: "4821", type: 1 },
        { name: "SSO enforced", value: "true", type: 2 },
        { name: "Login name", value: "Username", type: 3 },
      ],
      passwordHistory: [
        { password: "Old-pass-2025!", lastUsedDate: iso(120) },
        { password: "older-pass-2024", lastUsedDate: iso(500) },
      ],
    }),
    base("gmail", "login", "Google", {
      favorite: true,
      login: login("yuki.example@gmail.com", "pa55-word-google-42", [
        "https://accounts.google.com",
        "android://com.google.android.gm",
      ]),
    }),
    base("aws", "login", "AWS console", {
      organizationName: "Family",
      editable: false,
      folderId: "work",
      login: login(
        "admin",
        "Aws-shared-pw-77",
        ["https://signin.aws.amazon.com"],
        "otpauth://totp/AWS?secret=GEZDGNBVGY3TQOJQ",
      ),
    }),
    base("boa", "login", "Bank of America", {
      reprompt: true,
      folderId: "finance",
      login: login("yuki_boa", "B4nk-only-pass!", ["https://www.bankofamerica.com"]),
      notes: "Security question: first pet = Mochi",
    }),
    base("netflix", "login", "Netflix", {
      login: login("yuki.example@gmail.com", null, ["netflix.com"], null, true),
    }),
    base("router", "login", "Home router", {
      login: login("admin", "router-admin-pw", ["http://192.168.0.1"]),
      notes: "TP-Link AX55, closet shelf.",
    }),
    base("chase", "card", "Chase Sapphire Preferred", {
      favorite: true,
      folderId: "finance",
      card: card("YUKI TANAKA", "Visa", "4147202264431337", "08", "2029", "512"),
    }),
    base("citi", "card", "Citi Double Cash", {
      folderId: "finance",
      card: card("YUKI TANAKA", "Mastercard", "5424180123019876", "11", "2027", null),
    }),
    base("debit", "card", "Debit card", {
      reprompt: true,
      folderId: "finance",
      card: card("YUKI TANAKA", null, "6011000990570123", "02", "2028", "077"),
    }),
    base("amex", "card", "Amex Gold", {
      card: card("YUKI TANAKA", "Amex", "378282246310005", "05", "2030", "1234"),
    }),
    base("me", "identity", "Me", {
      identity: {
        ...emptyIdentity,
        title: "Ms",
        firstName: "Yuki",
        lastName: "Tanaka",
        email: "yuki.example@gmail.com",
        phone: "+1 415 555 0134",
        address1: "500 Market St Apt 12",
        city: "San Francisco",
        state: "CA",
        postalCode: "94105",
        country: "US",
        ssn: "123-45-6789",
        passportNumber: "X12345678",
      },
    }),
    base("wifi", "note", "Wi-Fi", {
      notes: "Home: Tanaka-5G / sunny-window-42\nGuest: Tanaka-Guest / welcome-2026",
    }),
    base("recovery", "note", "Recovery codes", {
      reprompt: true,
      notes: "GitHub: 1a2b3-c4d5e 6f7a8-b9c0d\nGoogle: 4021 7731 0937 2201",
    }),
    base("deploy", "sshKey", "Server deploy key", {
      editable: false,
      sshKey: {
        privateKey:
          "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\nQyNTUxOQAAACBmb2NrLWtleS1mb3ItdGhlLW1vY2stY29yZS1vbmx5AAAAAA==\n-----END OPENSSH PRIVATE KEY-----",
        publicKey:
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZvY2sta2V5LWZvci10aGUtbW9jay1jb3JlLW9ubHk deploy@srv",
        fingerprint: "SHA256:mVnFq3cJ8m3m0WlqQxk1tYxYv2bS0n6p6dQm8l2tW4E",
      },
    }),
    base("other", "other", "Travel document", {
      editable: false,
      notes: "Additional fields are available in the web vault.",
    }),
    base("twitter", "login", "Twitter", {
      deleted: true,
      revisionDate: iso(12),
      login: login("yuki_tw", "old-twitter-pw", ["https://twitter.com"]),
    }),
    base("oldcard", "card", "Expired Visa", {
      deleted: true,
      revisionDate: iso(20),
      card: card("YUKI TANAKA", "Visa", "4111111111111111", "01", "2024", "999"),
    }),
  ];
}

const ICONS: Record<string, string> = {
  github: favicon("G", "#24292f"),
  gmail: favicon("G", "#ea4335"),
  aws: favicon("a", "#ff9900"),
  boa: favicon("B", "#c4122f"),
  netflix: favicon("N", "#e50914"),
};

function subtitle(d: ItemDetail): string {
  if (d.login) {
    return d.login.username ?? "";
  }
  if (d.card) {
    const tail = d.card.locked
      ? `*${d.card.locked.last4}`
      : d.card.number
        ? `*${d.card.number.slice(-4)}`
        : "";
    return [d.card.brand, tail].filter((s) => s).join(", ");
  }
  if (d.identity) {
    return [d.identity.firstName, d.identity.lastName].filter((s) => s).join(" ");
  }
  if (d.sshKey) {
    return d.sshKey.fingerprint ?? "";
  }
  return "";
}

export function createMockCore(params: URLSearchParams): VaultCore {
  const delay = Number(params.get("delay") ?? 250);
  const wait = (ms = delay) => new Promise((r) => setTimeout(r, ms));
  const servers: ServerOption[] = [
    { id: "us", label: "bitwarden.com" },
    { id: "eu", label: "bitwarden.eu" },
    { id: "vw", label: "vault.yutsukey.com" },
  ];
  let auth: AuthState = { status: "loggedOut" };
  const startAs = params.get("state") ?? "locked";
  const account = { email: "yuki.example@gmail.com", server: "vw" as ServerId };
  let pending: { email: string; server: ServerId; step: "twoFactor" | "newDevice" } | null = null;
  let items = sampleItems();
  const userId = "demo";
  const stored = new Map<string, CardView>();
  let verification: CardVerification = {};
  const cardFingerprints = async () => {
    const hashes: Fingerprints = {};
    for (const item of items) {
      if (item.card?.locked) {
        hashes[item.id] = await cardFingerprint(stored.get(item.id)!);
      }
    }
    return hashes;
  };
  let simulateEdit = params.has("stale");
  let backup:
    | {
        time: number;
        check: string;
        cards: { id: string; values: CardView; locked: boolean }[];
      }
    | undefined;
  const resetDevice = () => {
    verification = {};
    backup = undefined;
    for (const item of items) {
      const raw = stored.get(item.id);
      if (raw) {
        item.card = cardFrom(raw, true, false);
      }
    }
  };
  let folders: Folder[] = [
    { id: "finance", name: "Finance" },
    { id: "personal", name: "Personal" },
    { id: "work", name: "Work" },
  ];
  let settings: Settings = { ...defaultSettings };
  const cardKey = new CardKeyMemory();
  let lastSync: Date | null = new Date(Date.now() - 7 * 60_000);
  const stateListeners = new Set<(s: AuthState) => void>();
  const vaultListeners = new Set<() => void>();
  let hiddenAt: number | null = null;

  const setAuth = (s: AuthState) => {
    cardKey.forget();
    auth = s;
    stateListeners.forEach((l) => l(s));
  };
  const changed = () => vaultListeners.forEach((l) => l());
  const requireUnlocked = () => {
    if (auth.status !== "unlocked") {
      throw new MockError("SessionExpired", "The vault is locked.");
    }
  };
  const find = (id: string) => {
    const d = items.find((i) => i.id === id);
    if (!d) {
      throw new MockError("ServerError", "Item not found.");
    }
    return d;
  };
  const writable = (id: string) => {
    const d = find(id);
    if (!d.editable) {
      throw new MockError("NotEditable");
    }
    return d;
  };

  let lockTimer: number | undefined;
  // Mirrors the real core's auto-lock so the UI's lock path can be exercised.
  document.addEventListener("visibilitychange", () => {
    clearTimeout(lockTimer);
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      if (settings.autoLockMinutes === 0 && auth.status === "unlocked") {
        core.lock();
      } else if (auth.status === "unlocked") {
        lockTimer = window.setTimeout(() => core.lock(), settings.autoLockMinutes * 60_000);
      }
    } else if (
      hiddenAt !== null &&
      auth.status === "unlocked" &&
      Date.now() - hiddenAt >= settings.autoLockMinutes * 60_000
    ) {
      core.lock();
    }
  });

  const core: VaultCore = {
    servers,
    version: "2026.12.0-mock",

    async start() {
      await loadSdk();
      const key = params.has("nosecond") ? null : await checkedKey(userId, SECOND);
      for (const item of items) {
        const c = item.card;
        if (c?.number) {
          const locked = key && ["chase", "citi", "debit"].includes(item.id);
          const raw = {
            brand: c.brand ?? undefined,
            cardholderName: c.cardholderName ?? undefined,
            number: c.number,
            code: c.code ?? undefined,
            expMonth: c.expMonth ?? undefined,
            expYear: c.expYear ?? undefined,
          };
          if (key && locked) {
            Object.assign(raw, await sealSecrets({ ...c, number: c.number }, key));
          }
          stored.set(item.id, raw);
          item.card = cardFrom(raw, !!locked, false);
        }
      }
      if (key) {
        verification = { check: await cardLockCheck(key), fingerprints: await cardFingerprints() };
      }
      if (params.has("fresh")) {
        resetDevice();
      }
      if (startAs === "unlocked") {
        auth = { status: "unlocked", ...account };
      } else if (startAs === "locked") {
        auth = { status: "locked", ...account };
      }
    },
    state: () => auth,
    onState(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },

    async login(server, email, masterPassword): Promise<LoginResult> {
      await wait();
      if (masterPassword !== MASTER) {
        return { kind: "error", message: "Username or password is incorrect. Try again." };
      }
      if (email.includes("2fa")) {
        pending = { email, server, step: "twoFactor" };
        return {
          kind: "twoFactor",
          methods: ["authenticator", "email"],
          emailHint: "y***@example.com",
        };
      }
      if (email.includes("fido")) {
        pending = { email, server, step: "twoFactor" };
        return { kind: "twoFactor", methods: [], otherMethodsOnly: true };
      }
      if (email.includes("newdevice")) {
        pending = { email, server, step: "newDevice" };
        return { kind: "newDeviceCode", emailHint: "y***@example.com" };
      }
      account.email = email;
      account.server = server;
      setAuth({ status: "unlocked", email, server });
      return { kind: "ok" };
    },
    async submitTwoFactor(_method: TwoFactorMethod, code: string): Promise<LoginResult> {
      await wait();
      if (!pending) {
        return { kind: "error", message: "Start the login again." };
      }
      if (code !== CODE) {
        return { kind: "error", message: "Two-step token is invalid. Try again." };
      }
      account.email = pending.email;
      account.server = pending.server;
      pending = null;
      setAuth({ status: "unlocked", ...account });
      return { kind: "ok" };
    },
    async sendTwoFactorEmail() {
      await wait();
    },
    async submitNewDeviceCode(code: string): Promise<LoginResult> {
      await wait();
      if (!pending) {
        return { kind: "error", message: "Start the login again." };
      }
      if (code !== CODE) {
        return { kind: "error", message: "Invalid new device OTP." };
      }
      account.email = pending.email;
      account.server = pending.server;
      pending = null;
      setAuth({ status: "unlocked", ...account });
      return { kind: "ok" };
    },
    async resendNewDeviceCode() {
      await wait();
    },
    cancelLogin() {
      pending = null;
    },

    async unlock(pw) {
      await wait(400);
      if (pw !== MASTER) {
        return false;
      }
      setAuth({ status: "unlocked", ...account });
      return true;
    },
    async verifyMasterPassword(pw) {
      await wait();
      return pw === MASTER;
    },
    lock() {
      if (auth.status === "unlocked") {
        setAuth({ status: "locked", email: auth.email, server: auth.server });
      }
    },
    async logout() {
      cardKey.forget();
      resetDevice();
      await wait(50);
      setAuth({ status: "loggedOut" });
    },

    async sync() {
      requireUnlocked();
      await wait(700);
      requireUnlocked();
      if (params.has("offline")) {
        throw new MockError("Offline");
      }
      if (simulateEdit && verification.check) {
        simulateEdit = false;
        const raw = stored.get("chase")!;
        const key = await checkedKey(userId, SECOND);
        const real = await openSecrets(raw, null, key, SECOND);
        Object.assign(raw, await sealSecrets({ ...real, code: "234" }, key));
      }
      verification = checkAfterSync(verification, await cardFingerprints());
      cardKey.peek(verification.check);
      lastSync = new Date();
      changed();
    },
    lastSync: () => lastSync,
    onVaultChange(listener) {
      vaultListeners.add(listener);
      return () => vaultListeners.delete(listener);
    },

    items(): ItemSummary[] {
      if (auth.status !== "unlocked") {
        return [];
      }
      return items
        .map((d) => ({
          id: d.id,
          type: d.type,
          name: d.name,
          subtitle: subtitle(d),
          favorite: d.favorite,
          folderId: d.folderId,
          organizationName: d.organizationName,
          deleted: d.deleted,
          hasTotp: !!d.login?.totp,
          hasPasskey: !!d.login?.hasPasskey,
          cardLocked: !!d.card?.locked,
          iconUrl: ICONS[d.id] ?? null,
          revisionDate: d.revisionDate,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    folders: () => (auth.status === "unlocked" ? [...folders] : []),
    async item(id) {
      requireUnlocked();
      await wait(30);
      requireUnlocked();
      return structuredClone(find(id));
    },
    async totp(id) {
      requireUnlocked();
      const d = find(id);
      if (!d.login?.totp) {
        return null;
      }
      const period = 30;
      const now = Date.now() / 1000;
      // Fixed example codes rotate without implementing any authenticator logic.
      const code = Math.floor(now / period) % 2 ? "458913" : "720651";
      return { code, period, remaining: Math.ceil(period - (now % period)) };
    },

    async save(draft: ItemDraft) {
      requireUnlocked();
      await wait(500);
      requireUnlocked();
      const existing = draft.id ? writable(draft.id) : null;
      const id = draft.id ?? `new-${Date.now()}`;
      let cardOut: ItemDetail["card"] = null;
      if (draft.type === "card" && draft.card) {
        const firstLock = !core.hasSecondPassword();
        const verified = firstLock || core.hasCardCheck();
        const built = await buildCard(
          draft.card,
          stored.get(id),
          !!existing?.card?.locked,
          userId,
          firstLock ? undefined : verification.check,
          cardKey,
        );
        requireUnlocked();
        if (built.check && firstLock) {
          verification = {};
        }
        if (built.check && !verification.check && !verification.stale) {
          verification.fingerprints = await cardFingerprints();
        }
        verification = await checkAfterWrite(
          verification,
          id,
          built.locked ? built.card : null,
          built.check,
        );
        requireUnlocked();
        if (verified && built.enteredKey && verification.check) {
          cardKey.remember(built.enteredKey, verification.check);
        }
        stored.set(id, built.card);
        cardOut = cardFrom(built.card, built.locked, false);
      }
      const detail: ItemDetail = {
        ...(existing ??
          base(id, draft.type, draft.name, { creationDate: new Date().toISOString() })),
        type: draft.type,
        name: draft.name,
        notes: draft.notes,
        favorite: draft.favorite,
        folderId: draft.folderId,
        fields: draft.fields,
        login: draft.login
          ? { ...draft.login, hasPasskey: existing?.login?.hasPasskey ?? false }
          : null,
        card: cardOut,
        identity: draft.identity,
        revisionDate: new Date().toISOString(),
      };
      if (
        existing?.login?.password &&
        draft.login &&
        existing.login.password !== draft.login.password
      ) {
        detail.passwordHistory = [
          { password: existing.login.password, lastUsedDate: new Date().toISOString() },
          ...existing.passwordHistory,
        ];
      }
      items = existing ? items.map((i) => (i.id === id ? detail : i)) : [...items, detail];
      changed();
      return id;
    },
    async trash(id) {
      await wait();
      requireUnlocked();
      writable(id).deleted = true;
      changed();
    },
    async restore(id) {
      await wait();
      requireUnlocked();
      writable(id).deleted = false;
      changed();
    },
    async deletePermanently(id) {
      await wait();
      requireUnlocked();
      writable(id);
      items = items.filter((i) => i.id !== id);
      stored.delete(id);
      verification = await checkAfterWrite(verification, id, null);
      changed();
    },
    async createFolder(name) {
      await wait();
      requireUnlocked();
      const f = { id: `f-${Date.now()}`, name };
      folders = [...folders, f].sort((a, b) => a.name.localeCompare(b.name));
      changed();
      return f;
    },

    hasSecondPassword: () => auth.status === "unlocked" && items.some((i) => i.card?.locked),
    hasCardCheck: () => auth.status === "unlocked" && !!verification.check,
    cardCheckStale: () => auth.status === "unlocked" && !!verification.stale,
    secondPasswordRemembered: () => core.hasCardCheck() && !!cardKey.peek(verification.check),
    forgetSecondPassword: () => cardKey.forget(),
    onSecondPasswordForgotten: (listener) => cardKey.onForget(listener),
    touchSecondPassword() {
      cardKey.use(verification.check);
    },
    async setCardLocked(id, locked) {
      requireUnlocked();
      find(id).card = cardFrom(stored.get(id)!, locked, false);
      verification = await checkAfterWrite(verification, id, locked ? stored.get(id)! : null);
      changed();
    },
    async revealCard(id, pw) {
      requireUnlocked();
      const item = find(id);
      const key =
        pw === undefined
          ? cardKey.use(verification.check)
          : await checkedKey(userId, pw, verification.check).catch(() => null);
      if (!key || !item.card?.locked) {
        return null;
      }
      const real = await openSecrets(stored.get(id)!, null, key, pw);
      const next = await cardLockCheck(key);
      const preview = verification.check ? undefined : await cardFingerprints();
      requireUnlocked();
      if (pw !== undefined && next === verification.check) {
        cardKey.remember(key, next);
      }
      return {
        ...real,
        revisionDate: item.revisionDate,
        confirm: !preview
          ? undefined
          : async () => {
              requireUnlocked();
              const fingerprints = await cardFingerprints();
              if (
                verification.check ||
                !(id in fingerprints) ||
                cardsChanged(preview, fingerprints)
              ) {
                throw new MockError("SecondPasswordUnconfirmed");
              }
              requireUnlocked();
              verification = { check: next, fingerprints };
              cardKey.remember(key, next);
            },
      };
    },
    async checkSecondPassword(pw): Promise<SecondPasswordCheck> {
      requireUnlocked();
      const { check } = verification;
      const key = check && (await checkedKey(userId, pw, check).catch(() => null));
      requireUnlocked();
      if (!key || !check || check !== verification.check) {
        return "wrong";
      }
      cardKey.remember(key, check);
      return "ok";
    },
    async changeSecondPassword(oldPw, newPw, ids) {
      requireUnlocked();
      const oldCheck = requireCardCheck(verification.check);
      const oldKey = await checkedKey(userId, oldPw, oldCheck);
      const newKey = await checkedKey(userId, newPw);
      const updates = new Map<string, CardView>();
      for (const id of ids) {
        const raw = stored.get(id)!;
        writable(id);
        const real = await openSecrets(raw, null, oldKey, oldPw);
        updates.set(id, { ...raw, ...(await sealSecrets(real, newKey)) });
      }
      if (updates.size) {
        const next = await cardLockCheck(newKey);
        requireUnlocked();
        const cards = [...updates.keys()].map((id) => ({
          id,
          values: storedSecrets(stored.get(id)!),
          locked: !!writable(id).card?.locked,
        }));
        backup = { time: Date.now(), check: oldCheck, cards };
        cardKey.forget();
        for (const [id, raw] of updates) {
          stored.set(id, raw);
          find(id).card = cardFrom(raw, true, false);
          verification = await checkAfterWrite(verification, id, raw, next);
        }
        changed();
      }
      return { changed: updates.size, failed: 0 };
    },
    lastSecondPasswordChange: () =>
      auth.status === "unlocked" && backup ? new Date(backup.time) : null,
    async undoLastSecondPasswordChange(currentPassword, previousPassword) {
      requireUnlocked();
      if (!backup) {
        throw new MockError("NotEditable");
      }
      await checkedKey(userId, currentPassword, requireCardCheck(verification.check));
      await checkedKey(userId, previousPassword, backup.check);
      requireUnlocked();
      cardKey.forget();
      const restores = backup.cards.map((c) => ({ ...c, item: writable(c.id) }));
      for (const { id, values, locked, item } of restores) {
        const raw = { ...stored.get(id), ...values };
        stored.set(id, raw);
        item.card = cardFrom(raw, locked, false);
        verification = await checkAfterWrite(verification, id, locked ? raw : null, backup.check);
      }
      backup = undefined;
      changed();
    },

    generatePassword(o: GeneratorOptions) {
      const sets = [
        o.uppercase ? "ABCDEFGHJKLMNPQRSTUVWXYZ" : "",
        o.lowercase ? "abcdefghijkmnopqrstuvwxyz" : "",
        o.numbers ? "23456789" : "",
        o.special ? "!@#$%^&*" : "",
      ].filter((s) => s);
      const all = sets.join("");
      const pick = (chars: string) => {
        const limit = 256 - (256 % chars.length);
        const b = new Uint8Array(1);
        do {
          crypto.getRandomValues(b);
        } while (b[0] >= limit);
        return chars[b[0] % chars.length];
      };
      const out = sets.map(pick);
      while (out.length < o.length) {
        out.push(pick(all));
      }
      return out.join("");
    },

    settings: () => ({ ...settings }),
    async updateSettings(patch) {
      settings = { ...settings, ...patch };
      settings.rememberSecondPassword = rememberDuration(settings.rememberSecondPassword);
      cardKey.configure(settings.rememberSecondPassword);
    },
  };
  return core;
}
