import { BehaviorSubject, distinctUntilChanged, firstValueFrom, map, switchMap } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AbstractStorageService } from "@bitwarden/common/platform/abstractions/storage.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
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
export type DeviceState = { cards: Record<string, Mode>; check?: string; backup?: Backup };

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
  private displayedUser?: UserId;
  private choices: DeviceState["cards"] = {};
  private readonly status = new BehaviorSubject<{
    userId?: UserId;
    check?: string;
    backupTime?: number;
  }>({});
  readonly status$ = this.status.asObservable();

  async init(storage: AbstractStorageService, accounts: AccountService) {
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
    return (await this.storage.get<DeviceState>(storageKey(userId))) ?? { cards: {} };
  }

  async locked(userId: UserId, cipher: CipherView) {
    return (
      (Array.isArray(cipher.fields) && cipher.fields.some(isLegacyCardLockField)) ||
      (await this.read(userId)).cards[cipher.id] !== "plain"
    );
  }

  async update(userId: UserId, cards: DeviceState["cards"], check?: string) {
    await this.withState(userId, async (current, save) => {
      await save({
        ...current,
        cards: { ...current.cards, ...cards },
        check: check ?? current.check,
      });
    });
  }

  /** Serialize backup, vault writes and check replacement across extension windows. */
  async withState<T>(
    userId: UserId,
    run: (current: DeviceState, save: (next: DeviceState) => Promise<void>) => Promise<T>,
  ) {
    const key = storageKey(userId);
    return navigator.locks.request(key, async () => {
      return run(await this.read(userId), async (next) => {
        if ((await firstValueFrom(this.accounts.activeAccount$))?.id !== userId) {
          throw new Error("Account changed");
        }
        await this.storage.save(key, next);
        if (userId === this.displayedUser) {
          this.display(next);
        }
      });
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
  ): Promise<{ values: CardSecrets; converted?: CipherView; confirm?: string } | null> {
    if (password.length < SECOND_PASSWORD_MIN_LENGTH) {
      return null;
    }
    const key = await deriveCardLockKey(password, userId);
    const check = await cardLockCheck(key);
    const current = await this.read(userId);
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
    if (findLegacyCardLock(cipher.fields)) {
      const draft = withCardValues(cipher, await lockCardSecrets(values, key));
      if ((await firstValueFrom(this.accounts.activeAccount$))?.id !== userId) {
        return null;
      }
      const converted = await ciphers.updateWithServer(draft, userId, cipher);
      await this.update(userId, { [cipher.id]: "locked" }, check);
      return { values, converted };
    }
    return { values, confirm: current.check ? undefined : check };
  }
}

export const cardLocks = new BrowserCardLocks();
