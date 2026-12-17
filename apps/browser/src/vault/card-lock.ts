import {
  BehaviorSubject,
  EMPTY,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  switchMap,
} from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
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
  cardLockCheck,
  deriveCardLockKey,
  findLegacyCardLock,
  isLegacyCardLockField,
  lockCardSecrets,
  SECOND_PASSWORD_MIN_LENGTH,
  unlockCardSecrets,
  unlockLegacyCard,
  unlockLegacySecondKey,
  withoutLegacyCardLockField,
} from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import { BrowserApi } from "../platform/browser/browser-api";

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

type Confirmation = { check: string; snapshot: string };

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
    watch = false,
  ) {
    this.ciphers = ciphers;
    this.storage = storage;
    this.accounts = accounts;
    CipherViewLikeUtils.localCardLocked = (id) => this.choices[id] !== "plain";
    const user$ = accounts.activeAccount$.pipe(
      map((account) => account?.id),
      distinctUntilChanged(),
    );
    BrowserApi.storageChangeListener((changes, area) => {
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
            this.displayedUser = userId;
            this.display({ cards: {} });
            if (userId) {
              await this.refresh(userId);
            }
          }),
        )
        .subscribe(() => ready());
    });
    if (watch) {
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
      return run(state, save);
    });
  }

  async clear(userId: UserId) {
    const key = storageKey(userId);
    await navigator.locks.request(key, () => this.storage.remove(key));
    if (userId === this.displayedUser) {
      this.display({ cards: {} });
    }
  }

  async open(
    cipher: CipherView,
    userId: UserId,
    password: string,
    ciphers: CipherService,
    requiredCheck?: string,
  ): Promise<{
    values: CardSecrets;
    converted?: CipherView;
    confirm?: Confirmation;
    stale?: boolean;
  } | null> {
    if (password.length < SECOND_PASSWORD_MIN_LENGTH) {
      return null;
    }
    const key = await deriveCardLockKey(password, userId);
    const check = await cardLockCheck(key);
    return this.withState(userId, async (current, save) => {
      if (requiredCheck && current.check !== requiredCheck) {
        throw new Error("Card lock check changed");
      }
      if (current.check && current.check !== check) {
        return null;
      }
      const values = await readSecrets(cipher, password, key);
      if (!values) {
        return null;
      }
      if (findLegacyCardLock(cipher.fields) && !current.stale) {
        const draft = withCardValues(cipher, await lockCardSecrets(values, key));
        if ((await firstValueFrom(this.accounts.activeAccount$))?.id !== userId) {
          return null;
        }
        const converted = await ciphers.updateWithServer(draft, userId, cipher);
        await save(await this.afterSave(userId, current, converted, true, check));
        return { values, converted };
      }
      if (current.check) {
        return { values };
      }
      const fingerprints = await this.snapshot(userId, { ...current.cards, [cipher.id]: "locked" });
      if (fingerprints[cipher.id] !== (await cardFingerprint(cipher))) {
        throw new Error("Card changed before confirmation");
      }
      return {
        values,
        confirm: { check, snapshot: await digest(fingerprints) },
        stale: current.stale,
      };
    });
  }
}

export const cardLocks = new BrowserCardLocks();
