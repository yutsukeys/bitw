import type {
  CardView,
  Cipher,
  CipherId,
  FolderId,
  OrganizationId,
  UnsignedSharedKey,
  UserId,
  CipherEditRequest,
  CipherListView,
  CipherView,
  FieldView,
  Folder as SdkFolder,
  PasswordManagerClient,
  Repository,
} from "@bitwarden/sdk-internal";

import { CoreError, toCoreError } from "./errors";
import { CLIENT_VERSION, SDK_DEVICE_TYPE, ServerApi } from "./http";
import { kdfFrom, unlockMaterialFrom, type UnlockMaterial } from "./keys";
import {
  TwoFactorProvider,
  masterPasswordHash,
  prelogin,
  requestToken,
  type Prelogin,
  type TokenOutcome,
} from "./login";
import {
  CipherKind,
  cipherTypeOf,
  detailFrom,
  fieldsFromDraft,
  summaryFrom,
  typeFromDraft,
} from "./mapping";
import { loadSdk, type Sdk } from "./sdk";
import {
  SECOND_PASSWORD_FIELD_NAME,
  SECOND_PASSWORD_MIN_LENGTH,
  cardLockFieldValue,
  createSecondKey,
  findCardLock,
  isCardLockField,
  lockCard,
  rewrapSecondKey,
  unlockCard,
  unlockSecondKey,
  withWrap,
  withoutCardLockField,
  type CardLockEnvelope,
  type SecondKey,
  type SecondPasswordWrap,
} from "./second-password";
import { KeyValueStore } from "./store";
import type {
  AuthState,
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
} from "./types";
import { decodeAccessToken, emptyToNull, normalizeEmail, prop, randomId } from "./util";

const APP_VERSION = "2026.12.0";
const DEFAULT_SETTINGS: Settings = { autoLockMinutes: 5 };
// The SDK decrypts lists in batches so its memory use stays bounded, as the extension does.
const DECRYPT_BATCH = 250;

const KEY_DEVICE = "device";
const KEY_SETTINGS = "settings";
const KEY_SESSION = "session";
const KEY_VAULT = "vault";
const rememberKey = (server: ServerId, email: string) => `remember:${server}:${email}`;

interface SavedSession {
  server: ServerId;
  email: string;
  userId: string;
  refreshToken: string | null;
  /** From the token response; the sync's newer copy in the snapshot wins. */
  unlock: UnlockMaterial;
}

interface OrganizationInfo {
  id: string;
  name: string;
  /** The organization key shared with this user ("4." RSA EncString). */
  key: string | null;
}

/** The last sync, as encrypted as the server sent it: enough to unlock and browse offline. */
interface VaultSnapshot {
  userId: string;
  syncedAt: string;
  organizations: OrganizationInfo[];
  ciphers: Cipher[];
  folders: SdkFolder[];
  unlock: UnlockMaterial | null;
}

interface PendingLogin {
  api: ServerApi;
  server: ServerId;
  email: string;
  password: string;
  prelogin: Prelogin;
  hash: string;
  /** Past the password step: errors now mean a wrong code, and the login stays open for a retry. */
  secondStep: boolean;
}

/** An in-memory repository the SDK reads and writes during edits (client-managed state). */
class MemoryRepository<T> implements Repository<T> {
  readonly map = new Map<string, T>();
  async get(id: string): Promise<T | null> {
    return this.map.get(id) ?? null;
  }
  async list(): Promise<T[]> {
    return [...this.map.values()];
  }
  async set(id: string, value: T): Promise<void> {
    this.map.set(id, value);
  }
  async setBulk(values: [string, T][]): Promise<void> {
    for (const [id, value] of values) {
      this.map.set(id, value);
    }
  }
  async remove(id: string): Promise<void> {
    this.map.delete(id);
  }
  async removeBulk(keys: string[]): Promise<void> {
    keys.forEach((k) => this.map.delete(k));
  }
  async removeAll(): Promise<void> {
    this.map.clear();
  }
}

export class DefaultVaultCore implements VaultCore {
  readonly servers: ServerOption[] = [
    { id: "us", label: "bitwarden.com" },
    { id: "eu", label: "bitwarden.eu" },
    { id: "vw", label: "vault.yutsukey.com" },
  ];
  readonly version = APP_VERSION;

  private readonly store = new KeyValueStore();
  private sdk: Sdk | null = null;
  private deviceId: string | null = null;
  private settingsValue: Settings = { ...DEFAULT_SETTINGS };
  private session: SavedSession | null = null;
  private snapshot: VaultSnapshot | null = null;
  private api: ServerApi | null = null;
  private pending: PendingLogin | null = null;
  private loginAttempt = 0;
  private generation = 0;

  // Unlocked state: all of it is dropped on lock.
  private client: PasswordManagerClient | null = null;
  private cipherRepo = new MemoryRepository<Cipher>();
  private folderRepo = new MemoryRepository<SdkFolder>();
  private summaries: ItemSummary[] = [];
  private folderList: Folder[] = [];
  private envelopes = new Map<string, CardLockEnvelope>();
  private totpKeys = new Map<string, string | null>();

  // Password generation also works while locked.
  private toolClient: PasswordManagerClient | null = null;
  private readonly stateListeners = new Set<(state: AuthState) => void>();
  private readonly vaultListeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private hiddenAt: number | null = null;
  private lockTimer: ReturnType<typeof setTimeout> | null = null;

  async start(): Promise<void> {
    this.deviceId = (await this.store.get<string>(KEY_DEVICE)) ?? null;
    if (this.deviceId == null) {
      this.deviceId = randomId();
      await this.store.set(KEY_DEVICE, this.deviceId);
    }
    this.settingsValue = { ...DEFAULT_SETTINGS, ...(await this.store.get<Settings>(KEY_SETTINGS)) };
    this.session = (await this.store.get<SavedSession>(KEY_SESSION)) ?? null;
    this.snapshot = (await this.store.get<VaultSnapshot>(KEY_VAULT)) ?? null;
    if (this.snapshot != null && this.snapshot.userId !== this.session?.userId) {
      this.snapshot = null;
    }
    this.sdk = await loadSdk();
    this.toolClient = this.newClient(null);
    if (this.session != null) {
      this.api = this.makeApi(this.session.server);
      this.api.tokens = { accessToken: null, refreshToken: this.session.refreshToken };
    }
    this.watchVisibility();
    this.emitState();
  }

  state(): AuthState {
    if (this.session == null) {
      return { status: "loggedOut" };
    }
    const { email, server } = this.session;
    return this.client != null
      ? { status: "unlocked", email, server }
      : { status: "locked", email, server };
  }

  onState(listener: (state: AuthState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onVaultChange(listener: () => void): () => void {
    this.vaultListeners.add(listener);
    return () => this.vaultListeners.delete(listener);
  }

  async login(server: ServerId, email: string, masterPassword: string): Promise<LoginResult> {
    this.cancelLogin();
    if (this.session != null) {
      return { kind: "error", message: "Log out before signing in to another account" };
    }
    const attempt = this.loginAttempt;
    const normalized = normalizeEmail(email);
    const api = this.makeApi(server);
    try {
      const pre = await prelogin(api, normalized);
      if (attempt !== this.loginAttempt) {
        throw new Error("Login cancelled");
      }
      const hash = await masterPasswordHash(this.requireSdk(), masterPassword, pre.salt, pre.kdf);
      if (attempt !== this.loginAttempt) {
        throw new Error("Login cancelled");
      }
      const pending: PendingLogin = {
        api,
        server,
        email: normalized,
        password: masterPassword,
        prelogin: pre,
        hash,
        secondStep: false,
      };
      this.pending = pending;
      const remembered = await this.store.get<string>(rememberKey(server, normalized));
      this.assertPending(pending);
      const outcome = await requestToken(api, {
        email: normalized,
        hash,
        twoFactor:
          remembered != null
            ? { provider: TwoFactorProvider.Remember, token: remembered, remember: false }
            : undefined,
      });
      if (outcome.kind === "twoFactor" && remembered != null) {
        // The remembered device was not accepted; it is useless now.
        await this.store.delete(rememberKey(server, normalized));
      }
      return await this.continueLogin(pending, outcome);
    } catch (error) {
      if (attempt === this.loginAttempt) {
        this.cancelLogin();
      }
      return { kind: "error", message: toCoreError(error).message };
    }
  }

  async submitTwoFactor(
    method: TwoFactorMethod,
    code: string,
    remember: boolean,
  ): Promise<LoginResult> {
    const pending = this.requirePending();
    const provider = method === "email" ? TwoFactorProvider.Email : TwoFactorProvider.Authenticator;
    try {
      const outcome = await requestToken(pending.api, {
        email: pending.email,
        hash: pending.hash,
        twoFactor: { provider, token: code.replace(/\s+/g, ""), remember },
      });
      return await this.continueLogin(pending, outcome);
    } catch (error) {
      return { kind: "error", message: toCoreError(error).message };
    }
  }

  async sendTwoFactorEmail(): Promise<void> {
    const pending = this.requirePending();
    await pending.api.api(
      "POST",
      "/two-factor/send-email-login",
      {
        email: pending.email,
        masterPasswordHash: pending.hash,
        ssoEmail2FaSessionToken: "",
        deviceIdentifier: pending.api.deviceId,
        authRequestAccessCode: "",
        authRequestId: "",
      },
      false,
    );
  }

  async submitNewDeviceCode(code: string): Promise<LoginResult> {
    const pending = this.requirePending();
    try {
      const outcome = await requestToken(pending.api, {
        email: pending.email,
        hash: pending.hash,
        newDeviceOtp: code.replace(/\s+/g, ""),
      });
      return await this.continueLogin(pending, outcome);
    } catch (error) {
      return { kind: "error", message: toCoreError(error).message };
    }
  }

  async resendNewDeviceCode(): Promise<void> {
    const pending = this.requirePending();
    await pending.api.api(
      "POST",
      "/accounts/resend-new-device-otp",
      { email: pending.email, masterPasswordHash: pending.hash },
      false,
    );
  }

  cancelLogin(): void {
    this.loginAttempt++;
    this.pending = null;
  }

  private assertPending(pending: PendingLogin): void {
    if (pending !== this.pending) {
      throw new Error("Login cancelled");
    }
  }

  private async continueLogin(pending: PendingLogin, outcome: TokenOutcome): Promise<LoginResult> {
    this.assertPending(pending);
    switch (outcome.kind) {
      case "ok":
        return await this.finishLogin(pending, outcome.body);
      case "twoFactor":
        pending.secondStep = true;
        // The other clients send the code on their own when email is the only way.
        if (outcome.methods.length === 1 && outcome.methods[0] === "email") {
          await this.sendTwoFactorEmail().catch(() => undefined);
        }
        return {
          kind: "twoFactor",
          methods: outcome.methods,
          emailHint: outcome.emailHint,
          otherMethodsOnly: outcome.otherMethodsOnly || undefined,
        };
      case "newDevice":
        pending.secondStep = true;
        return { kind: "newDeviceCode", emailHint: pending.email };
      case "error":
        if (!pending.secondStep) {
          this.cancelLogin();
        }
        return { kind: "error", message: outcome.message };
    }
  }

  private async finishLogin(pending: PendingLogin, body: unknown): Promise<LoginResult> {
    const accessToken: string = prop(body, "access_token");
    const refreshToken = prop(body, "refresh_token");
    const userId = decodeAccessToken(accessToken).sub;
    if (userId == null) {
      this.cancelLogin();
      return { kind: "error", message: "The server sent an unreadable session token" };
    }
    const rememberToken = prop(body, "TwoFactorToken");
    if (typeof rememberToken === "string" && rememberToken !== "") {
      await this.store.set(rememberKey(pending.server, pending.email), rememberToken);
    }
    const unlock = unlockMaterialFrom({
      masterPasswordUnlock: prop(prop(body, "UserDecryptionOptions"), "MasterPasswordUnlock"),
      legacyKey: prop(body, "Key"),
      accountKeys: prop(body, "AccountKeys"),
      privateKey: prop(body, "PrivateKey"),
      email: pending.email,
      fallbackKdf: kdfFrom(body) ?? pending.prelogin.kdf,
    });
    if (unlock == null) {
      this.cancelLogin();
      return { kind: "error", message: "This account has no master password key this app can use" };
    }
    this.assertPending(pending);
    this.lock();
    const generation = this.generation;
    this.session = {
      server: pending.server,
      email: pending.email,
      userId,
      refreshToken: typeof refreshToken === "string" ? refreshToken : null,
      unlock,
    };
    this.snapshot = null;
    this.api = pending.api;
    this.api.tokens = { accessToken, refreshToken: this.session.refreshToken };
    try {
      await this.fetchSync(true);
    } catch (error) {
      if (this.api === pending.api) {
        await this.logout();
      }
      throw error;
    }
    if (generation !== this.generation || !(await this.unlock(pending.password))) {
      this.emitState();
      return { kind: "error", message: "Logged in, but the vault keys could not be opened" };
    }
    return { kind: "ok" };
  }

  async unlock(masterPassword: string): Promise<boolean> {
    const session = this.session;
    if (session == null) {
      return false;
    }
    const material = this.snapshot?.unlock ?? session.unlock;
    if (material.accountState == null) {
      throw new CoreError(
        "ServerError",
        "The account's private key is missing; sync and try again",
      );
    }
    if (this.client != null) {
      return this.verifyMasterPassword(masterPassword);
    }
    const generation = ++this.generation;
    const client = this.newClient(this.api);
    try {
      await client.crypto().initialize_user_crypto({
        userId: session.userId as unknown as UserId,
        email: session.email,
        kdfParams: material.kdf,
        accountCryptographicState: material.accountState,
        method: {
          masterPasswordUnlock: {
            password: masterPassword,
            master_password_unlock: {
              kdf: material.kdf,
              masterKeyWrappedUserKey: material.wrappedUserKey,
              salt: material.salt,
            },
          },
        },
        upgradeToken: material.upgradeToken ?? undefined,
      });
    } catch {
      // A wrong password fails the user key's MAC; nothing else is checked before this point.
      this.disposeClient(client);
      return false;
    }
    if (generation !== this.generation) {
      this.disposeClient(client);
      return false;
    }
    this.client = client;
    try {
      await this.reloadVault(client);
    } catch (error) {
      if (client !== this.client) {
        return false;
      }
      this.lock();
      throw error;
    }
    if (client !== this.client) {
      return false;
    }
    this.emitState();
    this.emitVault();
    return true;
  }

  async verifyMasterPassword(masterPassword: string): Promise<boolean> {
    const material = this.snapshot?.unlock ?? this.session?.unlock;
    if (material == null) {
      return false;
    }
    try {
      const key = this.requireSdk().PureCrypto.decrypt_user_key_with_master_password(
        material.wrappedUserKey,
        masterPassword,
        material.salt,
        material.kdf,
      );
      key.fill(0);
      return true;
    } catch {
      return false;
    }
  }

  private disposeClient(client: PasswordManagerClient): void {
    // Other SDK handles can still reference the key store after the main handle is freed.
    void client
      .unlock()
      .lock()
      .catch(() => undefined)
      .finally(() => client.free());
  }

  lock(): void {
    this.generation++;
    this.cancelLogin();
    const wasUnlocked = this.client != null;
    if (this.client != null) {
      this.disposeClient(this.client);
    }
    this.client = null;
    // An SDK request completing after lock may still write to its original repositories.
    this.cipherRepo = new MemoryRepository<Cipher>();
    this.folderRepo = new MemoryRepository<SdkFolder>();
    this.summaries = [];
    this.folderList = [];
    this.envelopes.clear();
    this.totpKeys.clear();
    if (wasUnlocked) {
      this.emitState();
      this.emitVault();
    }
  }

  async logout(): Promise<void> {
    this.lock();
    this.session = null;
    this.snapshot = null;
    this.api = null;
    await this.store.saveAccount(null, null);
    this.emitState();
  }

  sync(): Promise<void> {
    return this.exclusive(async () => {
      const client = this.client;
      await this.fetchSync();
      if (client != null && client === this.client) {
        await this.reloadVault(client);
        this.emitVault();
      }
    });
  }

  lastSync(): Date | null {
    return this.snapshot != null ? new Date(this.snapshot.syncedAt) : null;
  }

  private async fetchSync(initial = false): Promise<void> {
    const session = this.requireSession();
    const api = this.requireApi();
    const body = await api.api("GET", "/sync?excludeDomains=true");
    const profile = prop(body, "profile");
    const ciphers = prop(body, "ciphers");
    const folders = prop(body, "folders");
    if (
      api !== this.api ||
      prop(profile, "id") !== session.userId ||
      !Array.isArray(ciphers) ||
      !Array.isArray(folders)
    ) {
      throw new CoreError("ServerError", "Incomplete or unexpected vault response");
    }
    const userDecryption = prop(body, "userDecryption");
    const organizations: OrganizationInfo[] = (prop(profile, "organizations") ?? []).map(
      (o: unknown) => ({
        id: String(prop(o, "id")),
        name: String(prop(o, "name") ?? ""),
        key: typeof prop(o, "key") === "string" ? prop(o, "key") : null,
      }),
    );
    const unlock = unlockMaterialFrom({
      masterPasswordUnlock: prop(userDecryption, "masterPasswordUnlock"),
      legacyKey: prop(profile, "key"),
      accountKeys: prop(profile, "accountKeys"),
      privateKey: prop(profile, "privateKey"),
      upgradeToken: prop(userDecryption, "v2UpgradeToken"),
      email: session.email,
      fallbackKdf: session.unlock.kdf,
    });
    const snapshot: VaultSnapshot = {
      userId: session.userId,
      syncedAt: new Date().toISOString(),
      organizations,
      ciphers,
      folders,
      unlock: unlock?.accountState != null ? unlock : (this.snapshot?.unlock ?? null),
    };
    if (initial) {
      await this.store.saveAccount(this.session, snapshot);
    } else {
      await this.store.set(KEY_VAULT, snapshot);
    }
    if (api === this.api) {
      this.snapshot = snapshot;
    }
  }

  private async reloadVault(client: PasswordManagerClient): Promise<void> {
    await this.initOrganizations();
    this.assertClient(client);
    this.loadRepositories();
    await this.decryptAll();
    this.assertClient(client);
  }

  private async initOrganizations(): Promise<void> {
    const client = this.requireClient();
    const keys = new Map<OrganizationId, UnsignedSharedKey>();
    for (const org of this.snapshot?.organizations ?? []) {
      if (org.key != null) {
        keys.set(org.id as unknown as OrganizationId, org.key as UnsignedSharedKey);
      }
    }
    if (keys.size === 0) {
      return;
    }
    try {
      await client.crypto().initialize_org_crypto({ organizationKeys: keys });
    } catch {
      // Organization items then fail to decrypt and are left out; personal items still work.
    }
  }

  private loadRepositories(): void {
    this.cipherRepo.map.clear();
    this.folderRepo.map.clear();
    for (const c of this.snapshot?.ciphers ?? []) {
      if (c.id != null) {
        this.cipherRepo.map.set(String(c.id), c);
      }
    }
    for (const f of this.snapshot?.folders ?? []) {
      if (f.id != null) {
        this.folderRepo.map.set(String(f.id), f);
      }
    }
  }

  private async decryptAll(): Promise<void> {
    const client = this.requireClient();
    const ciphers = [...this.cipherRepo.map.values()];
    const summaries: ItemSummary[] = [];
    this.envelopes.clear();
    this.totpKeys.clear();
    for (let i = 0; i < ciphers.length; i += DECRYPT_BATCH) {
      const result = await client
        .vault()
        .ciphers()
        .decrypt_list_with_failures(ciphers.slice(i, i + DECRYPT_BATCH));
      this.assertClient(client);
      for (const view of result.successes) {
        const summary = this.summarize(view);
        if (summary != null) {
          summaries.push(summary);
        }
      }
    }
    this.summaries = sortByName(summaries);
    const folders: Folder[] = [];
    for (const folder of this.folderRepo.map.values()) {
      try {
        const view = client.vault().folders().decrypt(folder);
        if (view.id != null) {
          folders.push({ id: String(view.id), name: view.name });
        }
      } catch {
        // An undecryptable folder name is left out.
      }
    }
    this.folderList = sortByName(folders);
  }

  private summarize(view: CipherListView): ItemSummary | null {
    if (view.id == null) {
      return null;
    }
    const id = String(view.id);
    const raw = this.cipherRepo.map.get(id);
    const { summary, envelope } = summaryFrom(view, {
      cipherType: raw?.type ?? 0,
      organizationName: this.organizationName(view.organizationId),
      iconsUrl: this.requireApi().urls.icons,
    });
    if (envelope != null && view.organizationId == null) {
      this.envelopes.set(id, envelope);
    } else {
      this.envelopes.delete(id);
    }
    return summary;
  }

  /** After a write: re-reads one cipher from the SDK's repository into the list and the saved vault. */
  private async refreshOne(id: string): Promise<void> {
    const client = this.requireClient();
    const raw = this.cipherRepo.map.get(id) ?? null;
    this.totpKeys.delete(id);
    this.summaries = this.summaries.filter((s) => s.id !== id);
    this.envelopes.delete(id);
    if (raw != null) {
      const result = await client.vault().ciphers().decrypt_list_with_failures([raw]);
      this.assertClient(client);
      const view = result.successes[0];
      const summary = view != null ? this.summarize(view) : null;
      if (summary != null) {
        this.summaries = sortByName([...this.summaries, summary]);
      }
    }
    await this.persistRepositories();
    this.emitVault();
  }

  private async persistRepositories(): Promise<void> {
    if (this.snapshot == null) {
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      ciphers: [...this.cipherRepo.map.values()],
      folders: [...this.folderRepo.map.values()],
    };
    await this.store.set(KEY_VAULT, this.snapshot);
  }

  items(): ItemSummary[] {
    return this.summaries.map((item) => ({ ...item }));
  }

  folders(): Folder[] {
    return this.folderList.map((folder) => ({ ...folder }));
  }

  async item(id: string): Promise<ItemDetail> {
    const view = await this.decryptOne(id);
    return detailFrom(view, this.organizationName(view.organizationId));
  }

  async totp(id: string): Promise<{ code: string; period: number; remaining: number } | null> {
    if (!this.totpKeys.has(id)) {
      const view = await this.decryptOne(id);
      this.totpKeys.set(
        id,
        view.login?.totp != null && view.login.totp !== "" ? view.login.totp : null,
      );
    }
    const key = this.totpKeys.get(id);
    if (key == null) {
      return null;
    }
    const now = Date.now();
    try {
      const { code, period } = this.requireClient().vault().totp().generate_totp(key, now);
      const remaining = period - (Math.floor(now / 1000) % period);
      return { code, period, remaining };
    } catch {
      // Not a TOTP secret the SDK understands.
      return null;
    }
  }

  save(draft: ItemDraft): Promise<string> {
    return this.exclusive(async () => {
      const client = this.requireClient();
      const original = draft.id != null ? await this.decryptOne(draft.id) : null;
      if (original != null) {
        this.assertEditable(original);
        if (original.type !== cipherTypeOf(draft.type)) {
          throw new CoreError("NotEditable", "The item type cannot be changed");
        }
      }
      if (draft.fields.some(isCardLockField)) {
        throw new CoreError("NotEditable", "That field name is reserved for card locks");
      }
      let fields = fieldsFromDraft(draft, original);
      let card: CardView | null = null;
      if (draft.type === "card") {
        const built = this.buildCard(draft, original);
        card = built.card;
        if (built.lockField != null) {
          fields = [...fields, built.lockField];
        }
      }
      const type = typeFromDraft(draft, original, card);
      const folderId = (draft.folderId ?? undefined) as unknown as FolderId | undefined;
      const notes = draft.notes == null || draft.notes === "" ? undefined : draft.notes;
      let saved: CipherView;
      try {
        if (original == null) {
          saved = await client.vault().ciphers().create({
            organizationId: undefined,
            collectionIds: [],
            folderId,
            name: draft.name,
            notes,
            favorite: draft.favorite,
            reprompt: 0,
            type,
            fields,
          });
        } else {
          saved = await client
            .vault()
            .ciphers()
            .edit({
              ...this.editRequest(original),
              folderId,
              favorite: draft.favorite,
              name: draft.name,
              notes,
              fields,
              type,
            });
        }
      } catch (error) {
        throw toCoreError(error);
      }
      this.assertClient(client);
      if (saved.id == null) {
        throw new CoreError("ServerError", "The server did not return the saved item");
      }
      const savedId = String(saved.id);
      await this.refreshOne(savedId);
      return savedId;
    });
  }

  trash(id: string): Promise<void> {
    return this.exclusive(async () => {
      const client = this.requireClient();
      this.assertEditable(await this.decryptOne(id));
      try {
        await client
          .vault()
          .ciphers()
          .soft_delete(id as unknown as CipherId);
      } catch (error) {
        throw toCoreError(error);
      }
      this.assertClient(client);
      const raw = this.cipherRepo.map.get(id);
      if (raw != null && raw.deletedDate == null) {
        // Kept in step with the server in case the SDK did not update its repository.
        raw.deletedDate = new Date().toISOString();
      }
      await this.refreshOne(id);
    });
  }

  restore(id: string): Promise<void> {
    return this.exclusive(async () => {
      const client = this.requireClient();
      this.assertEditable(await this.decryptOne(id));
      try {
        await client
          .vault()
          .ciphers()
          .restore(id as unknown as CipherId);
      } catch (error) {
        throw toCoreError(error);
      }
      this.assertClient(client);
      const raw = this.cipherRepo.map.get(id);
      if (raw != null && raw.deletedDate != null) {
        delete raw.deletedDate;
      }
      await this.refreshOne(id);
    });
  }

  deletePermanently(id: string): Promise<void> {
    return this.exclusive(async () => {
      const client = this.requireClient();
      this.assertEditable(await this.decryptOne(id));
      try {
        await client
          .vault()
          .ciphers()
          .delete(id as unknown as CipherId);
      } catch (error) {
        throw toCoreError(error);
      }
      this.assertClient(client);
      this.cipherRepo.map.delete(id);
      await this.refreshOne(id);
    });
  }

  createFolder(name: string): Promise<Folder> {
    return this.exclusive(async () => {
      const client = this.requireClient();
      let view;
      try {
        view = await client.vault().folders().create({ name });
      } catch (error) {
        throw toCoreError(error);
      }
      this.assertClient(client);
      if (view.id == null) {
        throw new CoreError("ServerError", "The server did not return the new folder");
      }
      const folder: Folder = { id: String(view.id), name: view.name };
      this.folderList = sortByName([...this.folderList.filter((f) => f.id !== folder.id), folder]);
      await this.persistRepositories();
      this.emitVault();
      return { ...folder };
    });
  }

  hasSecondPassword(): boolean {
    return this.envelopes.size > 0;
  }

  async revealCard(
    id: string,
    secondPassword: string,
  ): Promise<{ number: string; code: string | null } | null> {
    const view = await this.decryptOne(id);
    const envelope = findCardLock(view.fields);
    if (view.type !== CipherKind.Card || envelope == null) {
      return null;
    }
    const key = unlockSecondKey(envelope, secondPassword);
    if (key == null) {
      return null;
    }
    try {
      return unlockCard(envelope, key);
    } catch {
      // The wrap opened but the values were not made with that key.
      return null;
    } finally {
      key.fill(0);
    }
  }

  async checkSecondPassword(secondPassword: string): Promise<SecondPasswordCheck> {
    for (const wrap of this.distinctWraps()) {
      const key = unlockSecondKey(wrap, secondPassword);
      if (key != null) {
        key.fill(0);
        return "ok";
      }
    }
    return "wrong";
  }

  changeSecondPassword(
    oldPassword: string,
    newPassword: string,
  ): Promise<{ changed: number; failed: number }> {
    return this.exclusive(async () => {
      if (newPassword.length < SECOND_PASSWORD_MIN_LENGTH) {
        throw new Error(
          `The second password must be at least ${SECOND_PASSWORD_MIN_LENGTH} characters`,
        );
      }
      const client = this.requireClient();
      // Cards that share a wrap share a key: one derivation per distinct wrap.
      const groups = new Map<string, string[]>();
      let failed = 0;
      for (const [id, envelope] of this.envelopes) {
        const ids = groups.get(envelope.key) ?? [];
        ids.push(id);
        groups.set(envelope.key, ids);
      }
      let changed = 0;
      for (const ids of groups.values()) {
        const oldWrap = this.envelopes.get(ids[0]);
        const key = oldWrap != null ? unlockSecondKey(oldWrap, oldPassword) : null;
        if (key == null) {
          failed += ids.length;
          continue;
        }
        let newWrap: SecondPasswordWrap;
        try {
          newWrap = rewrapSecondKey(key, newPassword);
        } finally {
          key.fill(0);
        }
        for (const id of ids) {
          try {
            const view = await this.decryptOne(id);
            this.assertEditable(view);
            const envelope = findCardLock(view.fields);
            if (envelope == null || oldWrap == null || envelope.key !== oldWrap.key) {
              failed++;
              continue;
            }
            const fields = [
              ...withoutCardLockField(view.fields),
              lockFieldOf(withWrap(envelope, newWrap)),
            ];
            const card = { ...view.card, number: undefined, code: undefined };
            await client
              .vault()
              .ciphers()
              .edit({ ...this.editRequest(view), type: { card }, fields });
            this.assertClient(client);
            await this.refreshOne(id);
            changed++;
          } catch {
            this.assertClient(client);
            failed++;
          }
        }
      }
      return { changed, failed };
    });
  }

  /**
   * The card part of a save and, for a locked card, the envelope field to store with it.
   * A locked card's number and code are never stored as ordinary card fields.
   */
  private buildCard(
    draft: ItemDraft,
    original: CipherView | null,
  ): { card: CardView; lockField: FieldView | null } {
    const input = draft.card;
    if (!input) {
      throw new Error("Card details are missing");
    }
    const base: CardView = {
      cardholderName: input.cardholderName ?? undefined,
      brand: input.brand ?? undefined,
      expMonth: input.expMonth ?? undefined,
      expYear: input.expYear ?? undefined,
    };
    const existing = original != null ? findCardLock(original.fields) : null;
    if (existing == null && original?.fields?.some(isCardLockField)) {
      throw new CoreError("NotEditable", "The card lock is damaged or uses an unsupported format");
    }
    let lock = input.lock;
    // "none" on a card that is locked would drop its number and code; keep the lock instead.
    if (lock.mode === "none" && existing != null) {
      lock = { mode: "keep" };
    }
    switch (lock.mode) {
      case "none":
        return {
          card: { ...base, number: input.number ?? undefined, code: input.code ?? undefined },
          lockField: null,
        };
      case "keep": {
        const field = (original?.fields ?? []).find((f) => f.name === SECOND_PASSWORD_FIELD_NAME);
        if (existing == null || field == null) {
          throw new Error("This card is not locked");
        }
        // The envelope stays exactly as it was.
        return {
          card: base,
          lockField: { name: field.name, value: field.value, type: field.type },
        };
      }
      case "unlock": {
        if (existing == null) {
          throw new Error("This card is not locked");
        }
        const key = unlockSecondKey(existing, lock.secondPassword);
        if (key == null) {
          throw new CoreError("SecondPasswordWrong", "Wrong second password");
        }
        let values;
        try {
          values = unlockCard(existing, key);
        } catch {
          throw new CoreError("SecondPasswordWrong", "Wrong second password");
        } finally {
          key.fill(0);
        }
        return {
          card: {
            ...base,
            // A caller may turn the lock off without first populating the form.
            number: input.number ?? values.number,
            code:
              input.number == null && input.code == null
                ? (values.code ?? undefined)
                : (emptyToNull(input.code) ?? undefined),
          },
          lockField: null,
        };
      }
      case "lock": {
        const number = input.number ?? null;
        if (number == null || number === "") {
          if (existing == null) {
            throw new Error("Enter the card number to lock it");
          }
        }
        const { key, wrap } = this.secondKeyFor(
          lock.secondPassword,
          lock.newSecondPassword === true,
          existing,
        );
        try {
          let values = { number: number ?? "", code: input.code ?? null };
          if ((number == null || number === "") && existing != null) {
            // Re-locking without new values: carry the stored ones over under the same key.
            values = unlockCard(existing, key);
          }
          return { card: base, lockField: lockFieldOf(lockCard(values, key, wrap)) };
        } finally {
          key.fill(0);
        }
      }
    }
  }

  /** The account's second key for locking a card; the card's own envelope is tried first. */
  private secondKeyFor(
    password: string,
    isNew: boolean,
    own: CardLockEnvelope | null,
  ): { key: SecondKey; wrap: SecondPasswordWrap } {
    const wraps = own != null ? [own] : this.distinctWraps();
    if (wraps.length === 0) {
      if (!isNew) {
        throw new Error("Set a second password first");
      }
      return createSecondKey(password);
    }
    // One second password per account: a "new" one is still checked against the existing cards.
    for (const wrap of wraps) {
      const key = unlockSecondKey(wrap, password);
      if (key != null) {
        return { key, wrap: { kdf: wrap.kdf, salt: wrap.salt, key: wrap.key } };
      }
    }
    throw new CoreError("SecondPasswordWrong", "Wrong second password");
  }

  private distinctWraps(): SecondPasswordWrap[] {
    const seen = new Set<string>();
    const out: SecondPasswordWrap[] = [];
    for (const wrap of this.envelopes.values()) {
      if (!seen.has(wrap.key)) {
        seen.add(wrap.key);
        out.push(wrap);
      }
    }
    return out;
  }

  generatePassword(options: GeneratorOptions): string {
    const client = this.client ?? this.toolClient;
    if (client == null) {
      throw new Error("The app has not started");
    }
    const selected = options.uppercase || options.lowercase || options.numbers || options.special;
    return client.generator().password({
      length: Math.min(128, Math.max(5, Math.round(options.length))),
      uppercase: options.uppercase,
      lowercase: options.lowercase || !selected,
      numbers: options.numbers,
      special: options.special,
      avoidAmbiguous: false,
      minLowercase: undefined,
      minUppercase: undefined,
      minNumber: undefined,
      minSpecial: undefined,
    });
  }

  settings(): Settings {
    return { ...this.settingsValue };
  }

  async updateSettings(settings: Partial<Settings>): Promise<void> {
    const next = { ...this.settingsValue, ...settings };
    next.autoLockMinutes = Math.max(0, Math.round(Number(next.autoLockMinutes) || 0));
    await this.store.set(KEY_SETTINGS, next);
    this.settingsValue = next;
  }

  private newClient(api: ServerApi | null): PasswordManagerClient {
    const sdk = this.requireSdk();
    const urls = api?.urls;
    const client = new sdk.PasswordManagerClient(
      {
        // The SDK asks for a token before each of its own requests (create, edit, delete…).
        get_access_token: async () => api?.accessToken(),
      },
      // The SDK refuses keys that are present but undefined, so absent URLs are left out entirely.
      {
        ...(urls != null ? { apiUrl: urls.api, identityUrl: urls.identity } : {}),
        deviceType: SDK_DEVICE_TYPE,
        ...(this.deviceId != null ? { deviceIdentifier: this.deviceId } : {}),
        bitwardenClientVersion: CLIENT_VERSION,
      },
      new sdk.ManagedSettingsClient(),
    );
    if (api != null) {
      client.platform().state().register_client_managed_repositories({
        cipher: this.cipherRepo,
        folder: this.folderRepo,
        local_user_data_key_state: new MemoryRepository(),
        organization_shared_key: null,
        send: null,
        policy: null,
        organization: null,
      });
    }
    return client;
  }

  private makeApi(server: ServerId): ServerApi {
    if (this.deviceId == null) {
      throw new Error("The app has not started");
    }
    const api = new ServerApi(server, this.deviceId);
    this.wireApi(api);
    return api;
  }

  private wireApi(api: ServerApi): void {
    api.onTokens = async (tokens) => {
      if (this.session != null && this.api === api) {
        this.session = { ...this.session, refreshToken: tokens.refreshToken };
        await this.store.set(KEY_SESSION, this.session);
      }
    };
    api.onSessionExpired = async () => {
      if (this.api === api) {
        await this.logout();
      }
    };
  }

  private editRequest(view: CipherView): CipherEditRequest {
    if (view.id == null) {
      throw new Error("Item has no id");
    }
    return {
      id: view.id,
      organizationId: view.organizationId,
      folderId: view.folderId,
      favorite: view.favorite,
      reprompt: view.reprompt,
      name: view.name,
      notes: view.notes,
      fields: view.fields ?? [],
      type: viewType(view),
      revisionDate: view.revisionDate,
      archivedDate: view.archivedDate,
      attachments: view.attachments ?? [],
      key: view.key,
    };
  }

  private async decryptOne(id: string): Promise<CipherView> {
    const client = this.requireClient();
    const raw = this.cipherRepo.map.get(id);
    if (raw == null) {
      throw new Error("Item not found");
    }
    const view = await client.vault().ciphers().decrypt(raw);
    this.assertClient(client);
    return view;
  }

  private assertClient(client: PasswordManagerClient): void {
    if (this.client !== client) {
      throw new Error("The vault was locked");
    }
  }

  private assertEditable(view: CipherView): void {
    if (view.organizationId != null || !view.edit || view.partial) {
      throw new CoreError("NotEditable", "Organization items are read-only here");
    }
  }

  private organizationName(id: unknown): string | null {
    if (id == null) {
      return null;
    }
    return this.snapshot?.organizations.find((o) => o.id === String(id))?.name ?? "Organization";
  }

  /** Writes run one at a time so a sync cannot overwrite a save that is in flight. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const generation = this.generation;
    const run = this.queue.then(() => {
      if (generation !== this.generation) {
        throw new Error("The vault was locked");
      }
      return fn();
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private watchVisibility(): void {
    if (typeof document === "undefined") {
      return;
    }
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.hiddenAt = Date.now();
        const ms = this.settingsValue.autoLockMinutes * 60_000;
        if (ms === 0) {
          this.lock();
        } else {
          // Timers stop in a backgrounded iOS app; the check on return covers that case.
          this.lockTimer = setTimeout(() => this.lock(), ms);
        }
      } else {
        if (this.lockTimer != null) {
          clearTimeout(this.lockTimer);
          this.lockTimer = null;
        }
        const ms = this.settingsValue.autoLockMinutes * 60_000;
        if (this.hiddenAt != null && Date.now() - this.hiddenAt >= ms) {
          this.lock();
        }
        this.hiddenAt = null;
      }
    });
  }

  private emitState(): void {
    const state = this.state();
    for (const listener of this.stateListeners) {
      listener(state);
    }
  }

  private emitVault(): void {
    for (const listener of this.vaultListeners) {
      listener();
    }
  }

  private requireSdk(): Sdk {
    if (this.sdk == null) {
      throw new Error("The app has not started");
    }
    return this.sdk;
  }

  private requireSession(): SavedSession {
    if (this.session == null) {
      throw new CoreError("SessionExpired", "Not logged in");
    }
    return this.session;
  }

  private requireApi(): ServerApi {
    if (this.api == null) {
      throw new CoreError("SessionExpired", "Not logged in");
    }
    return this.api;
  }

  private requireClient(): PasswordManagerClient {
    if (this.client == null) {
      throw new Error("The vault is locked");
    }
    return this.client;
  }

  private requirePending(): PendingLogin {
    if (this.pending == null) {
      throw new Error("No login in progress");
    }
    return this.pending;
  }
}

function lockFieldOf(envelope: CardLockEnvelope): FieldView {
  // Text type: the SDK's list view only carries values of Text fields, and the list shows last6.
  return { name: SECOND_PASSWORD_FIELD_NAME, value: cardLockFieldValue(envelope), type: 0 };
}

function viewType(view: CipherView): CipherEditRequest["type"] {
  switch (view.type) {
    case CipherKind.Login:
      return { login: view.login ?? {} };
    case CipherKind.Card:
      return { card: view.card ?? {} };
    case CipherKind.Identity:
      return { identity: view.identity ?? {} };
    case CipherKind.SshKey:
      if (view.sshKey != null) {
        return { sshKey: view.sshKey };
      }
      break;
  }
  return { secureNote: view.secureNote ?? { type: 0 } };
}

function sortByName<T extends { name: string }>(list: T[]): T[] {
  return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}
