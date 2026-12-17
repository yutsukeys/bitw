import { BehaviorSubject } from "rxjs";

import { UserId } from "@bitwarden/common/types/guid";
import {
  CardLockKey,
  CardSecrets,
  cardLockCheck,
  deriveCardLockKey,
  lockCardSecrets,
  unlockCardSecrets,
} from "@bitwarden/common/vault/second-password";

export const rememberOptions = [0, 1, 5, 15, "lock"] as const;
export type RememberDuration = (typeof rememberOptions)[number];

export function rememberDuration(value: unknown): RememberDuration {
  return rememberOptions.find((option) => option === value) ?? 5;
}

/** The persistent Firefox background page owns the timer and the non-exportable key.
 * Extension windows can request a transformation, never retrieve the remembered key. */
export class CardKeyMemory {
  #entry?: { key: CardLockKey; check: string; deadline: number };
  #timer?: ReturnType<typeof setTimeout>;
  #user?: UserId;
  #generation = 0;
  readonly #remembered = new BehaviorSubject(false);
  readonly remembered$ = this.#remembered.asObservable();
  readonly #duration = new BehaviorSubject<RememberDuration>(5);
  readonly duration$ = this.#duration.asObservable();

  get duration() {
    return this.#duration.value;
  }

  session(user?: UserId) {
    if (user !== this.#user) {
      this.forget();
      this.#user = user;
    }
  }

  configure(value: unknown) {
    const duration = rememberDuration(value);
    if (duration !== this.#duration.value) {
      this.forget();
      this.#duration.next(duration);
    }
  }

  forget() {
    this.#generation++;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#entry = undefined;
    if (this.#remembered.value) {
      this.#remembered.next(false);
    }
  }

  validate(user: UserId, check?: string) {
    if (
      this.#entry &&
      this.#user === user &&
      (check !== this.#entry.check || Date.now() >= this.#entry.deadline)
    ) {
      this.forget();
    }
  }

  get remembered() {
    return this.#remembered.value;
  }

  touch() {
    if (this.#entry && Date.now() >= this.#entry.deadline) {
      this.forget();
    }
    if (this.#entry) {
      this.#restart(this.#entry.key, this.#entry.check);
    }
  }

  #restart(key: CardLockKey, check: string) {
    const duration = this.#duration.value;
    if (duration === 0 || key.userId !== this.#user) {
      return;
    }
    clearTimeout(this.#timer);
    const delay = duration === "lock" ? Infinity : duration * 60000;
    this.#entry = { key, check, deadline: Date.now() + delay };
    if (duration !== "lock") {
      this.#timer = setTimeout(() => this.forget(), delay);
    }
    if (!this.#remembered.value) {
      this.#remembered.next(true);
    }
  }

  async use(
    user: UserId,
    check: string | undefined,
    values: CardSecrets,
    operation: "open" | "seal",
  ) {
    this.validate(user, check);
    const entry = this.#entry;
    if (!entry || user !== this.#user) {
      return;
    }
    const transform = operation === "open" ? unlockCardSecrets : lockCardSecrets;
    const result = await transform(values, entry.key);
    if (this.#entry === entry) {
      this.touch();
      return this.#entry ? result : undefined;
    }
    return;
  }

  async prepare(password: string, user: UserId) {
    const generation = this.#generation;
    const key = await deriveCardLockKey(password, user);
    return this.#operations(key, await cardLockCheck(key), generation);
  }

  #operations(key: CardLockKey, check: string, generation: number) {
    return {
      check,
      open: (values: CardSecrets) => unlockCardSecrets(values, key),
      seal: (values: CardSecrets) => lockCardSecrets(values, key),
      // Only the successful device check, confirmation or save can promote this entry.
      remember: () => {
        if (generation === this.#generation) {
          this.#restart(key, check);
        }
      },
    };
  }
}
