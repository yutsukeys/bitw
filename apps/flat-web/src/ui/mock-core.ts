/**
 * An in-memory VaultCore with made-up data, for building and checking the UI without a server
 * (open the app with ?mock=1).
 *
 * Query options: state=loggedOut|locked|unlocked (default locked), nosecond (no locked cards yet,
 * so locking one sets a second password), offline (sync fails), delay=<ms> (default 250).
 * Passwords: master "password", second "secret12"; any two-step or new-device code "123456".
 * Emails containing "2fa", "newdevice" or "fido" walk the matching login steps.
 */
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
      card: {
        ...card("YUKI TANAKA", "Visa", null, "08", "2029", null),
        locked: { last6: "421337" },
      },
    }),
    base("citi", "card", "Citi Double Cash", {
      folderId: "finance",
      card: {
        ...card("YUKI TANAKA", "Mastercard", null, "11", "2027", null),
        locked: { last6: "009876" },
      },
    }),
    base("debit", "card", "Debit card", {
      reprompt: true,
      folderId: "finance",
      card: { ...card("YUKI TANAKA", null, null, "02", "2028", null), locked: { last6: "550123" } },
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

const LOCKED_VALUES: Record<string, { number: string; code: string | null }> = {
  chase: { number: "4147202264421337", code: "512" },
  citi: { number: "5424180123009876", code: null },
  debit: { number: "6011000990550123", code: "077" },
};

const ICONS: Record<string, string> = {
  github: favicon("G", "#24292f"),
  gmail: favicon("G", "#ea4335"),
  aws: favicon("a", "#ff9900"),
  boa: favicon("B", "#c4122f"),
  netflix: favicon("N", "#e50914"),
};

function last6(n: string): string {
  return n.replace(/\D/g, "").slice(-6);
}

function subtitle(d: ItemDetail): string {
  if (d.login) {
    return d.login.username ?? "";
  }
  if (d.card) {
    const tail = d.card.locked
      ? `*${d.card.locked.last6}`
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
  const secrets = new Map<string, { number: string; code: string | null }>(
    Object.entries(LOCKED_VALUES),
  );
  let secondPassword: string | null = SECOND;
  if (params.has("nosecond")) {
    secondPassword = null;
    items = items.map((i) =>
      i.card?.locked
        ? {
            ...i,
            card: {
              ...i.card,
              locked: null,
              number: secrets.get(i.id)!.number,
              code: secrets.get(i.id)!.code,
            },
          }
        : i,
    );
    secrets.clear();
  }
  let folders: Folder[] = [
    { id: "finance", name: "Finance" },
    { id: "personal", name: "Personal" },
    { id: "work", name: "Work" },
  ];
  let settings: Settings = { autoLockMinutes: 5 };
  let lastSync: Date | null = new Date(Date.now() - 7 * 60_000);
  const stateListeners = new Set<(s: AuthState) => void>();
  const vaultListeners = new Set<() => void>();
  let hiddenAt: number | null = null;

  const setAuth = (s: AuthState) => {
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
      await wait(50);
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
        const { lock, ...c } = draft.card;
        switch (lock.mode) {
          case "keep": {
            const prev = existing?.card?.locked;
            if (!prev) {
              throw new MockError("ServerError", "Nothing to keep.");
            }
            cardOut = { ...c, number: null, code: null, locked: prev };
            break;
          }
          case "lock":
            if (lock.newSecondPassword) {
              if (secondPassword !== null && secrets.size > 0) {
                throw new MockError("SecondPasswordWrong");
              }
              secondPassword = lock.secondPassword;
            } else if (lock.secondPassword !== secondPassword) {
              throw new MockError("SecondPasswordWrong");
            }
            secrets.set(id, { number: c.number ?? "", code: c.code });
            cardOut = { ...c, number: null, code: null, locked: { last6: last6(c.number ?? "") } };
            break;
          case "unlock":
            if (lock.secondPassword !== secondPassword) {
              throw new MockError("SecondPasswordWrong");
            }
            secrets.delete(id);
            cardOut = { ...c, locked: null };
            break;
          default:
            cardOut = { ...c, locked: null };
        }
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
      secrets.delete(id);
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

    hasSecondPassword: () =>
      auth.status === "unlocked" && secondPassword !== null && secrets.size > 0,
    async revealCard(id, pw) {
      await wait(600);
      requireUnlocked();
      if (pw !== secondPassword) {
        return null;
      }
      const s = secrets.get(id);
      return s ? { ...s } : null;
    },
    async checkSecondPassword(pw): Promise<SecondPasswordCheck> {
      await wait(600);
      requireUnlocked();
      return pw === secondPassword ? "ok" : "wrong";
    },
    async changeSecondPassword(oldPw, newPw) {
      await wait(800);
      requireUnlocked();
      if (oldPw !== secondPassword) {
        return { changed: 0, failed: secrets.size };
      }
      secondPassword = newPw;
      return { changed: secrets.size, failed: 0 };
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
    },
  };
  return core;
}
