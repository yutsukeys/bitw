import {
  BehaviorSubject,
  EMPTY,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  of,
  startWith,
  switchMap,
} from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { AbstractStorageService } from "@bitwarden/common/platform/abstractions/storage.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  CardLockKey,
  CardSecrets,
  findLegacyCardLock,
  isLegacyCardLockField,
  SECOND_PASSWORD_MIN_LENGTH,
  unlockCardSecrets,
  unlockLegacyCard,
  unlockLegacySecondKey,
  withoutLegacyCardLockField,
} from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import { BrowserApi } from "../platform/browser/browser-api";

import { CardKeyMemory, RememberDuration, rememberDuration } from "./card-key-memory";

export const CARD_MEMORY_CHANGED = "cardKeyMemoryChanged";
const durationKey = "cardSecondPasswordDuration";

type Mode = "locked" | "plain";
type Backup = {
  time: number;
  check: string;
  entries: { cipher: CipherData; mode?: Mode }[];
};
export type DeviceState = {
  cards: Record<string, Mode>;
  check?: string;
  fingerprints?: Record<string, string>;
  stale?: boolean;
  backup?: Backup;
};

type Confirmation = { check: string; snapshot: string; remember?: () => void };

async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function cardFingerprint(cipher: CipherView) {
  return digest(cardValues(cipher.card));
}

function stale(state: DeviceState): DeviceState {
  return { cards: state.cards, backup: state.backup, stale: true };
}

function storageKey(userId: UserId) {
  return "cardLocks_" + userId;
}

export function cardValues(card: CardView): CardSecrets {
  return {
    number: card.number ?? "",
    code: card.code || null,
    expMonth: card.expMonth || null,
    expYear: card.expYear || null,
  };
}

export function withCardValues(cipher: CipherView, values: CardSecrets) {
  return Object.assign(new CipherView(), cipher, {
    card: Object.assign(new CardView(), cipher.card, values, {
      number: values.number || undefined,
      code: values.code ?? undefined,
      expMonth: values.expMonth ?? undefined,
      expYear: values.expYear ?? undefined,
    }),
    fields: withoutLegacyCardLockField(cipher.fields),
  });
}

/** A v1 wrap authenticates its own password. Refuse ambiguous or damaged fields. */
export async function readSecrets(cipher: CipherView, password: string, key: CardLockKey) {
  const stored = cardValues(cipher.card);
  if (!cipher.fields?.some(isLegacyCardLockField)) {
    return unlockCardSecrets(stored, key);
  }
  return readLegacy(cipher, password);
}

function readLegacy(cipher: CipherView, password: string) {
  const stored = cardValues(cipher.card);
  const legacy = findLegacyCardLock(cipher.fields);
  const raw = legacy && unlockLegacySecondKey(legacy, password);
  if (!raw) {
    return null;
  }
  try {
    return { ...stored, ...unlockLegacyCard(legacy, raw) };
  } finally {
    raw.fill(0);
  }
}

/** Shared by the popup and background. Backup items stay vault-encrypted on disk. */
export class BrowserCardLocks {
  memory = new CardKeyMemory();

  remembered$ = this.memory.remembered$;
  duration$ = this.memory.duration$;

  forget() {
    this.memory.forget();
  }

  touch() {
    this.memory.touch();
  }

  async setDuration(value: RememberDuration) {
    const duration = rememberDuration(value);
    await this.storage.save(durationKey, duration);
    this.memory.configure(duration);
  }

  private storage!: AbstractStorageService;
  private accounts!: AccountService;
  private ciphers!: CipherService;
  private displayedUser?: UserId;
  private choices: DeviceState["cards"] = {};
  private readonly status = new BehaviorSubject<{
    userId?: UserId;
    check?: string;
    backupTime?: number;
  }>({});
  readonly status$ = this.status.asObservable();

  async init(
    storage: AbstractStorageService,
    accounts: AccountService,
    ciphers: CipherService,
    auth?: AuthService,
    background?: CardKeyMemory,
  ) {
    if (background) {
      this.memory = background;
      // Firefox invalidates popup objects on close. Keep every subscriber in its
      // own window and query the background on a data-free change notification.
      const changes = BrowserApi.messageListener$().pipe(
        filter((message) => (message as { command?: string })?.command === CARD_MEMORY_CHANGED),
        startWith(null),
      );
      this.remembered$ = changes.pipe(
        map(() => background.remembered),
        distinctUntilChanged(),
      );
      this.duration$ = changes.pipe(
        map(() => background.duration),
        distinctUntilChanged(),
      );
    } else {
      this.memory.configure(await storage.get(durationKey));
    }
    this.ciphers = ciphers;
    this.storage = storage;
    this.accounts = accounts;
    CipherViewLikeUtils.localCardLocked = (id) => this.choices[id] !== "plain";
    const user$ = accounts.activeAccount$.pipe(
      map((account) => account?.id),
      distinctUntilChanged(),
    );
    BrowserApi.storageChangeListener((changes, area) => {
      if (!background && area === "local" && changes[durationKey]) {
        // Chrome events contain the storage service's serialized wrapper.
        void storage.get(durationKey).then(
          (value) => this.memory.configure(value),
          () => this.memory.configure(0),
        );
      }
      const userId = this.displayedUser;
      if (area === "local" && userId && changes[storageKey(userId)]) {
        void this.refresh(userId);
      }
    });
    // The synchronous cache is for rendering only. Read storage again when authorizing a fill.
    await new Promise<void>((ready) => {
      user$
        .pipe(
          switchMap(async (userId) => {
            // A newly opened popup has no local display state yet. Only a real
            // storage read may invalidate the background key.
            this.choices = {};
            this.status.next({ userId });
            this.displayedUser = userId;
            if (userId) {
              await this.refresh(userId);
            }
          }),
        )
        .subscribe(() => ready());
    });
    if (auth) {
      user$
        .pipe(
          switchMap((id) => {
            this.memory.session(undefined);
            return id
              ? auth
                  .authStatusFor$(id)
                  .pipe(
                    map((status) => (status === AuthenticationStatus.Unlocked ? id : undefined)),
                  )
              : of(undefined);
          }),
        )
        .subscribe((id) => this.memory.session(id));

      // Full sync, incremental changes and unlock all refresh this stream. List rows
      // lack the protected fields, so re-read only tracked cards under the write lock.
      user$
        .pipe(
          switchMap((userId) =>
            userId
              ? ciphers.cipherListViews$(userId).pipe(
                  filter((items) => items != null),
                  map(() => userId),
                )
              : EMPTY,
          ),
        )
        .subscribe((userId) => {
          if (this.displayedUser === userId) {
            void this.checkedState(userId)
              .then((state) => {
                if (this.displayedUser === userId) {
                  this.display(state);
                }
              })
              .catch(() => {
                // A lock or account switch can interrupt decryption. Never authorize from the cache.
                if (this.displayedUser === userId) {
                  this.status.next({ userId });
                }
              });
          }
        });
    }
  }

  private display(state: DeviceState) {
    if (this.displayedUser) {
      this.memory.validate(this.displayedUser, state.check);
    }
    this.choices = state.cards;
    this.status.next({
      userId: this.displayedUser,
      check: state.check,
      backupTime: state.backup?.time,
    });
  }

  private async refresh(userId: UserId) {
    try {
      const state = await this.read(userId);
      if (this.displayedUser === userId) {
        this.display(state);
      }
    } catch {
      if (this.displayedUser === userId) {
        this.display({ cards: {} });
      }
    }
  }

  async read(userId: UserId): Promise<DeviceState> {
    const state = (await this.storage.get<DeviceState>(storageKey(userId))) ?? { cards: {} };
    // A pre-upgrade check has no trustworthy baseline. Don't enroll possibly changed cards.
    return state.check && !state.fingerprints ? stale(state) : state;
  }

  async locked(userId: UserId, cipher: CipherView) {
    return (
      (Array.isArray(cipher.fields) && cipher.fields.some(isLegacyCardLockField)) ||
      (await this.read(userId)).cards[cipher.id] !== "plain"
    );
  }

  private async snapshot(
    userId: UserId,
    cards: DeviceState["cards"],
    tracked?: Record<string, string>,
  ) {
    const encrypted = await firstValueFrom(this.ciphers.ciphers$(userId));
    const ids = Object.values(encrypted)
      .filter(
        (item) =>
          item.type === CipherType.Card &&
          !item.partialData &&
          !item.deletedDate &&
          (!tracked || tracked[item.id] != null),
      )
      .map((item) => item.id)
      .sort();
    if (!ids.length) {
      return {};
    }
    const views = await this.ciphers.decryptByIds(userId, ids);
    if (views.length !== ids.length) {
      throw new Error("Cannot verify locked cards");
    }
    const entries = await Promise.all(
      views
        .filter((item) => cards[item.id] !== "plain" || item.fields?.some(isLegacyCardLockField))
        .map(async (item) => [item.id, await cardFingerprint(item)] as const),
    );
    return Object.fromEntries(entries) as Record<string, string>;
  }

  async checkedState(userId: UserId) {
    return this.withState(userId, async (state) => state);
  }

  async update(userId: UserId, cards: DeviceState["cards"], confirm?: Confirmation) {
    await this.withState(userId, async (current, save) => {
      const next = { ...current, cards: { ...current.cards, ...cards } };
      if (confirm) {
        const fingerprints = await this.snapshot(userId, next.cards);
        if (
          (current.check && current.check !== confirm.check) ||
          (await digest(fingerprints)) !== confirm.snapshot
        ) {
          throw new Error("Cards changed during confirmation");
        }
        await save({ ...next, check: confirm.check, fingerprints, stale: undefined });
        confirm.remember?.();
        return;
      }
      if (current.check) {
        const fingerprints = { ...current.fingerprints };
        const latest = await this.snapshot(userId, next.cards);
        for (const id of Object.keys(cards)) {
          if (latest[id]) {
            fingerprints[id] = latest[id];
          } else {
            delete fingerprints[id];
          }
        }
        next.fingerprints = fingerprints;
      }
      await save(next);
    });
  }

  /** Called inside withState after a successful save. A new lock must not clear a stale check. */
  async afterSave(
    userId: UserId,
    state: DeviceState,
    saved: CipherView,
    locked: boolean,
    check?: string,
  ): Promise<DeviceState> {
    const cards: DeviceState["cards"] = { ...state.cards, [saved.id]: locked ? "locked" : "plain" };
    if (state.stale || (!check && !state.check)) {
      return { ...state, cards };
    }
    const fingerprints =
      check && check !== state.check
        ? await this.snapshot(userId, cards)
        : { ...state.fingerprints };
    if (locked) {
      fingerprints[saved.id] = await cardFingerprint(saved);
    } else {
      delete fingerprints[saved.id];
    }
    return { ...state, cards, check: check ?? state.check, fingerprints };
  }

  /** Serialize backup, vault writes and check replacement across extension windows. */
  async withState<T>(
    userId: UserId,
    run: (current: DeviceState, save: (next: DeviceState) => Promise<void>) => Promise<T>,
  ) {
    const key = storageKey(userId);
    return navigator.locks.request(key, async () => {
      const save = async (next: DeviceState) => {
        if ((await firstValueFrom(this.accounts.activeAccount$))?.id !== userId) {
          throw new Error("Account changed");
        }
        await this.storage.save(key, next);
        if (userId === this.displayedUser) {
          this.display(next);
        }
      };
      let state = await this.read(userId);
      if (state.check) {
        const latest = await this.snapshot(userId, state.cards, state.fingerprints);
        if (Object.entries(latest).some(([id, hash]) => state.fingerprints?.[id] !== hash)) {
          state = stale(state);
          await save(state);
        }
      }
      this.memory.validate(userId, state.check);
      return run(state, save);
    });
  }

  async clear(userId: UserId) {
    if (this.displayedUser === userId) {
      this.forget();
    }
    const key = storageKey(userId);
    await navigator.locks.request(key, () => this.storage.remove(key));
    if (userId === this.displayedUser) {
      this.display({ cards: {} });
    }
  }

  async seal(values: CardSecrets, userId: UserId, existingCheck?: string, password?: string) {
    if (password === undefined) {
      if (existingCheck && this.memory.remembered) {
        const sealed = await this.memory.use(userId, existingCheck, values, "seal");
        if (sealed) {
          return { values: sealed, check: existingCheck };
        }
      }
      return;
    }
    if (password.length < SECOND_PASSWORD_MIN_LENGTH) {
      return;
    }
    const prepared = await this.memory.prepare(password, userId);
    if (existingCheck && prepared.check !== existingCheck) {
      return;
    }
    return {
      values: await prepared.seal(values),
      check: prepared.check,
      remember: prepared.remember,
    };
  }

  async open(
    cipher: CipherView,
    userId: UserId,
    password: string | undefined,
    ciphers: CipherService,
    requiredCheck?: string,
  ): Promise<{
    values: CardSecrets;
    converted?: CipherView;
    confirm?: Confirmation;
    stale?: boolean;
  } | null> {
    const legacy = cipher.fields?.some(isLegacyCardLockField);
    if (
      password === undefined
        ? legacy || !this.memory.remembered
        : password.length < SECOND_PASSWORD_MIN_LENGTH
    ) {
      return null;
    }
    return this.withState(userId, async (current, save) => {
      if (requiredCheck && current.check !== requiredCheck) {
        throw new Error("Card lock check changed");
      }
      if (password === undefined) {
        const values = await this.memory.use(
          userId,
          current.check,
          cardValues(cipher.card),
          "open",
        );
        return values ? { values } : null;
      }
      const prepared = await this.memory.prepare(password, userId);
      const { check, remember } = prepared;
      if (current.check && current.check !== check) {
        return null;
      }
      const values = legacy
        ? readLegacy(cipher, password)
        : await prepared.open(cardValues(cipher.card));
      if (!values) {
        return null;
      }
      if (findLegacyCardLock(cipher.fields) && !current.stale) {
        const draft = withCardValues(cipher, await prepared.seal(values));
        if ((await firstValueFrom(this.accounts.activeAccount$))?.id !== userId) {
          return null;
        }
        const converted = await ciphers.updateWithServer(draft, userId, cipher);
        await save(await this.afterSave(userId, current, converted, true, check));
        remember();
        return { values, converted };
      }
      if (current.check) {
        remember();
        return { values };
      }
      const fingerprints = await this.snapshot(userId, { ...current.cards, [cipher.id]: "locked" });
      if (fingerprints[cipher.id] !== (await cardFingerprint(cipher))) {
        throw new Error("Card changed before confirmation");
      }
      return {
        values,
        confirm: { check, snapshot: await digest(fingerprints), remember },
        stale: current.stale,
      };
    });
  }
}

export const cardLocks = new BrowserCardLocks();
