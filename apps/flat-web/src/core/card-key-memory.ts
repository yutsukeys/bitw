import type { CardLockKey } from "./second-password";
import type { Settings } from "./types";

type Duration = Settings["rememberSecondPassword"];

export const defaultSettings: Settings = { autoLockMinutes: 5, rememberSecondPassword: 5 };

export function rememberDuration(value: unknown): Duration {
  return value === 0 || value === 1 || value === 5 || value === 15 || value === "untilLock"
    ? value
    : defaultSettings.rememberSecondPassword;
}

/** Owned by one vault core. Never include this object in device or session storage. */
export class CardKeyMemory {
  private entry?: { key: CardLockKey; check: string; usedAt: number };
  private timer?: ReturnType<typeof setTimeout>;
  private duration = defaultSettings.rememberSecondPassword;
  private readonly listeners = new Set<() => void>();

  onForget(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  configure(duration: Duration) {
    // Lengthening the interval must not revive a key while timers are suspended.
    this.expire();
    this.duration = duration;
    this.schedule();
  }

  remember(key: CardLockKey, check: string) {
    if (this.duration !== 0) {
      this.entry = { key, check, usedAt: Date.now() };
      this.schedule();
    }
  }

  /** Rendering a status line or syncing must never extend the deadline. */
  peek(check: string | undefined) {
    this.expire();
    if (this.entry && this.entry.check !== check) {
      this.forget();
    }
    return this.entry?.key;
  }

  use(check: string | undefined) {
    const key = this.peek(check);
    if (key && this.entry) {
      this.entry.usedAt = Date.now();
      this.schedule();
    }
    return key;
  }

  forget() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.entry) {
      this.entry = undefined;
      this.listeners.forEach((listener) => listener());
    }
  }

  // iOS can suspend a page past its timeout. Check wall time on every access too.
  private expire() {
    if (!this.entry || this.duration === "untilLock") {
      return;
    }
    const remaining = this.entry.usedAt + this.duration * 60_000 - Date.now();
    if (remaining <= 0 || remaining > this.duration * 60_000) {
      this.forget();
      return;
    }
    return remaining;
  }

  private schedule() {
    clearTimeout(this.timer);
    const remaining = this.expire();
    if (remaining !== undefined) {
      this.timer = setTimeout(() => this.schedule(), remaining);
    }
  }
}
