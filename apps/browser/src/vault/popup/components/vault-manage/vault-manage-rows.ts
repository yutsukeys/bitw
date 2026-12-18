import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import {
  RestrictedCipherAction,
  RestrictedCipherPolicy,
} from "@bitwarden/common/vault/utils/restricted-cipher-policy";

import { PASSKEY_FILTER, TypeFilter } from "../../../passkey-filter";
import { PopupCipherViewLike } from "../../views/popup-cipher.view";

/** Display data for one cipher in the manager table. */
export interface ManageRow {
  id: string;
  cipher: PopupCipherViewLike;
  name: string;
  subtitle: string;
  /** Host of a login's first website without "www.", e.g. "github.com"; empty when there is none. */
  site: string;
  type: CipherType;
  typeLabelKey: string;
  typeIcon: string;
  /** Whether the item is a login that holds a passkey. */
  passkey: boolean;
  modified: Date | null;
  /** When the item was sent to the trash; `null` for items not in the trash. */
  deleted: Date | null;
  /** False for items that cannot be decrypted or are excluded from bulk writes. */
  selectable: boolean;
  /** Lower-cased name, subtitle, username and URIs, for the search box. */
  haystack: string;
}

export const ManageSortKey = Object.freeze({
  Name: "name",
  Subtitle: "subtitle",
  Site: "site",
  Type: "type",
  Modified: "modified",
} as const);
export type ManageSortKey = (typeof ManageSortKey)[keyof typeof ManageSortKey];

export const ManageSortDir = Object.freeze({ Asc: "asc", Desc: "desc" } as const);
export type ManageSortDir = (typeof ManageSortDir)[keyof typeof ManageSortDir];

export function toManageSortKey(value: string | null | undefined): ManageSortKey | undefined {
  return Object.values(ManageSortKey).find((k) => k === value);
}

/** Label key and icon per cipher type, in the order the type filter lists them. */
export const MANAGE_TYPES: ReadonlyArray<{ type: CipherType; labelKey: string; icon: string }> = [
  { type: CipherType.Login, labelKey: "typeLogin", icon: "bwi-globe" },
  { type: CipherType.Card, labelKey: "typeCard", icon: "bwi-credit-card" },
  { type: CipherType.Identity, labelKey: "typeIdentity", icon: "bwi-id-card" },
  { type: CipherType.SecureNote, labelKey: "typeNote", icon: "bwi-sticky-note" },
  { type: CipherType.SshKey, labelKey: "typeSshKey", icon: "bwi-key" },
  { type: CipherType.BankAccount, labelKey: "typeBankAccount", icon: "bwi-bank" },
  { type: CipherType.Passport, labelKey: "typePassport", icon: "bwi-passport" },
  { type: CipherType.DriversLicense, labelKey: "typeDriversLicense", icon: "bwi-id-card" },
];

export function toCipherType(value: string | null | undefined): CipherType | undefined {
  const n = Number(value);
  return MANAGE_TYPES.find((t) => t.type === n)?.type;
}

/** The type tab a `type` URL parameter names. */
export function toTypeFilter(value: string | null | undefined): TypeFilter | undefined {
  return value === PASSKEY_FILTER ? PASSKEY_FILTER : toCipherType(value);
}

function typeInfo(type: CipherType) {
  return MANAGE_TYPES.find((t) => t.type === type) ?? MANAGE_TYPES[0];
}

function parseDate(value: unknown): Date | null {
  if (value == null) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(String(value));
  return isNaN(date.getTime()) ? null : date;
}

function loginTerms(cipher: PopupCipherViewLike): string[] {
  const login = CipherViewLikeUtils.getLogin(cipher);
  if (login == null) {
    return [];
  }
  const uris = (login.uris ?? []).map((u) => u?.uri ?? "");
  return [login.username ?? "", ...uris];
}

/** The host a login is saved for, for the Website column. */
function siteOf(cipher: PopupCipherViewLike): string {
  const uri = CipherViewLikeUtils.uri(cipher);
  const host = uri ? Utils.getHost(uri) : null;
  return host ? host.replace(/^www\./, "") : "";
}

/**
 * Builds table rows from ciphers. The vault is shown as one flat list: folders and favorites are
 * kept on the server but not shown or used here.
 */
export function buildRows(
  ciphers: readonly PopupCipherViewLike[],
  i18n?: I18nService,
): ManageRow[] {
  return ciphers.map((cipher) => {
    const id = String(cipher.id);
    const type = CipherViewLikeUtils.getType(cipher);
    const info = typeInfo(type);
    const site = siteOf(cipher);
    // Keep the Website column's port when its host becomes the item name.
    const { name, subtitle } = CipherViewLikeUtils.rowLabel(cipher, i18n, site);
    const failed = CipherViewLikeUtils.decryptionFailure(cipher);

    return {
      id,
      cipher,
      name,
      subtitle,
      site,
      type,
      typeLabelKey: info.labelKey,
      typeIcon: info.icon,
      passkey: CipherViewLikeUtils.hasFido2Credentials(cipher),
      modified: parseDate(cipher.revisionDate),
      deleted: parseDate(cipher.deletedDate),
      selectable:
        !failed && RestrictedCipherPolicy.allows(cipher, RestrictedCipherAction.BulkSelect),
      haystack: [name, subtitle, ...loginTerms(cipher)].join("\n").toLowerCase(),
    };
  });
}

export interface ManageFilter {
  query: string;
  type: TypeFilter | undefined;
}

export function filterRows(rows: readonly ManageRow[], filter: ManageFilter): ManageRow[] {
  const terms = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(
    (row) =>
      (filter.type === undefined ||
        (filter.type === PASSKEY_FILTER ? row.passkey : row.type === filter.type)) &&
      terms.every((term) => row.haystack.includes(term)),
  );
}

/**
 * The date column: when a trashed item was deleted, otherwise when the item was last edited.
 */
export function rowDate(row: ManageRow): Date | null {
  return row.deleted ?? row.modified;
}

/** Counts rows per key, e.g. per type. */
export function countBy<K>(rows: readonly ManageRow[], key: (row: ManageRow) => K): Map<K, number> {
  const counts = new Map<K, number>();
  for (const row of rows) {
    const k = key(row);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/**
 * Sorts rows by a column. Ties (and empty values) fall back to the name so the order is stable;
 * empty details sort last in both directions.
 */
export function sortRows(
  rows: readonly ManageRow[],
  key: ManageSortKey,
  dir: ManageSortDir,
  collator: Intl.Collator,
  typeLabel: (row: ManageRow) => string,
): ManageRow[] {
  const sign = dir === ManageSortDir.Asc ? 1 : -1;
  const byName = (a: ManageRow, b: ManageRow) =>
    collator.compare(a.name, b.name) || a.id.localeCompare(b.id);

  const compare = (a: ManageRow, b: ManageRow): number => {
    switch (key) {
      case ManageSortKey.Subtitle: {
        if (!a.subtitle || !b.subtitle) {
          return !a.subtitle === !b.subtitle ? 0 : !a.subtitle ? 1 : -1;
        }
        return sign * collator.compare(a.subtitle, b.subtitle);
      }
      case ManageSortKey.Site: {
        if (!a.site || !b.site) {
          return !a.site === !b.site ? 0 : !a.site ? 1 : -1;
        }
        return sign * collator.compare(a.site, b.site);
      }
      case ManageSortKey.Type:
        return sign * collator.compare(typeLabel(a), typeLabel(b));
      case ManageSortKey.Modified:
        return sign * ((rowDate(a)?.getTime() ?? 0) - (rowDate(b)?.getTime() ?? 0));
      default:
        return sign * byName(a, b);
    }
  };

  return [...rows].sort((a, b) => compare(a, b) || byName(a, b));
}

/**
 * Date formatters by locale and shape. Building an `Intl.DateTimeFormat` costs far more than using
 * one, and the table asks for a label per row on every render, so each shape is built once.
 */
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(
  locale: string,
  shape: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}|${shape}`;
  let formatter = dateFormatters.get(key);
  if (formatter == null) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dateFormatters.set(key, formatter);
  }
  return formatter;
}

/**
 * Short "modified" label: a time for today, "Yesterday", the weekday within a week, then a short
 * date (with the year only when it differs from the current one).
 */
export function formatModified(
  date: Date | null,
  now: Date,
  locale: string,
  yesterday: string,
): string {
  if (date == null) {
    return "";
  }
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);

  if (days === 0) {
    return dateFormatter(locale, "time", { hour: "numeric", minute: "2-digit" }).format(date);
  }
  if (days === 1) {
    return yesterday;
  }
  if (days > 1 && days < 7) {
    return dateFormatter(locale, "weekday", { weekday: "short" }).format(date);
  }
  return date.getFullYear() === now.getFullYear()
    ? dateFormatter(locale, "day", { month: "short", day: "numeric" }).format(date)
    : dateFormatter(locale, "day-year", { month: "short", day: "numeric", year: "numeric" }).format(
        date,
      );
}

/** The full date and time, as `Date.toLocaleString(locale)` writes it. */
export function formatFullDate(date: Date | null, locale: string): string {
  if (date == null) {
    return "";
  }
  return dateFormatter(locale, "full", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).format(date);
}
