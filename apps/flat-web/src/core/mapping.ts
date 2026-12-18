/** Conversions between the SDK's cipher views and the shapes the UI works with. */
import { cipherLabel } from "@bitwarden/common/vault/utils/cipher-label";
import type {
  CardView,
  CipherListView,
  CipherView,
  CipherViewType,
  FieldView,
  IdentityView,
  LoginView,
} from "@bitwarden/sdk-internal";

import {
  lockedCardSubtitle,
  findLegacyCardLock,
  withoutLegacyCardLockField,
  cardLast4,
  isLegacyCardLockField,
} from "./second-password";
import type {
  CardDetail,
  CustomField,
  IdentityDetail,
  ItemDetail,
  ItemDraft,
  ItemSummary,
  ItemType,
  LoginDetail,
} from "./types";
import { emptyToNull } from "./util";

// Bitwarden's CipherType values (libs/common/src/vault/enums/cipher-type.ts).
export const CipherKind = Object.freeze({
  Login: 1,
  SecureNote: 2,
  Card: 3,
  Identity: 4,
  SshKey: 5,
} as const);

export function itemTypeOf(cipherType: number): ItemType {
  switch (cipherType) {
    case CipherKind.Login:
      return "login";
    case CipherKind.SecureNote:
      return "note";
    case CipherKind.Card:
      return "card";
    case CipherKind.Identity:
      return "identity";
    case CipherKind.SshKey:
      return "sshKey";
    default:
      return "other";
  }
}

export function cipherTypeOf(type: ItemDraft["type"]): number {
  switch (type) {
    case "login":
      return CipherKind.Login;
    case "note":
      return CipherKind.SecureNote;
    case "card":
      return CipherKind.Card;
    case "identity":
      return CipherKind.Identity;
  }
}

export interface SummaryContext {
  cipherType: number;
  organizationName: string | null;
  iconsUrl: string;
  locked: boolean;
}

export function summaryFrom(view: CipherListView, context: SummaryContext): ItemSummary {
  const type = itemTypeOf(context.cipherType);
  const envelope = type === "card" ? findLegacyCardLock(view.fields) : null;
  const locked = type === "card" && (context.locked || !!view.fields?.some(isLegacyCardLockField));
  const listType = view.type;
  const login = typeof listType === "object" && "login" in listType ? listType.login : null;
  const card = typeof listType === "object" && "card" in listType ? listType.card : null;
  // CardListView omits the number. The SDK already puts its final digits in the subtitle.
  const tail = envelope?.last6 ?? view.subtitle?.match(/\d{4}$/)?.[0];
  return {
    id: String(view.id),
    type,
    ...cipherLabel({
      name: view.name,
      type: context.cipherType,
      login,
      hasPassword: view.copyableFields?.includes("LoginPassword"),
      subtitle: locked && tail ? lockedCardSubtitle(card?.brand, tail) : view.subtitle,
    }),
    favorite: view.favorite,
    folderId: view.folderId != null ? String(view.folderId) : null,
    organizationName: context.organizationName,
    deleted: view.deletedDate != null,
    hasTotp: login?.totp != null && login.totp !== "",
    hasPasskey: login?.hasFido2 ?? false,
    cardLocked: locked,
    iconUrl: iconUrl(
      login?.uris?.map((u) => u.uri),
      context.iconsUrl,
    ),
    revisionDate: view.revisionDate,
  };
}

/** The favicon through this site's proxy, for the first web address of a login. */
function iconUrl(uris: (string | undefined)[] | undefined, iconsUrl: string): string | null {
  for (const raw of uris ?? []) {
    if (raw == null || raw === "") {
      continue;
    }
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    try {
      const url = new URL(withScheme);
      if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname.includes(".")) {
        return `${iconsUrl}/${encodeURIComponent(url.hostname)}/icon.png`;
      }
    } catch {
      // Not a web address; try the next one.
    }
  }
  return null;
}

export function detailFrom(
  view: CipherView,
  organizationName: string | null,
  locked: boolean,
): ItemDetail {
  const type = itemTypeOf(view.type);
  const envelope = type === "card" ? findLegacyCardLock(view.fields) : null;
  return {
    id: String(view.id),
    type,
    name: view.name,
    displayName: cipherLabel({
      name: view.name,
      type: view.type,
      login: view.login,
      hasPassword: !!view.login?.password,
    }).name,
    notes: emptyToNull(view.notes),
    favorite: view.favorite,
    folderId: view.folderId != null ? String(view.folderId) : null,
    organizationName,
    editable:
      view.organizationId == null &&
      view.edit &&
      !view.partial &&
      type !== "other" &&
      type !== "sshKey",
    reprompt: view.reprompt === 1,
    deleted: view.deletedDate != null,
    revisionDate: view.revisionDate,
    creationDate: view.creationDate ?? null,
    fields: withoutLegacyCardLockField(view.fields).map(customFieldFrom),
    login: type === "login" && view.login != null ? loginFrom(view.login) : null,
    card:
      type === "card"
        ? cardFrom(
            view.card ?? {},
            locked,
            !!view.fields?.some(isLegacyCardLockField),
            envelope?.last6,
          )
        : null,
    identity: type === "identity" && view.identity != null ? identityFrom(view.identity) : null,
    sshKey:
      type === "sshKey" && view.sshKey != null
        ? {
            privateKey: emptyToNull(view.sshKey.privateKey),
            publicKey: emptyToNull(view.sshKey.publicKey),
            fingerprint: emptyToNull(view.sshKey.fingerprint),
          }
        : null,
    passwordHistory: (view.passwordHistory ?? [])
      .map((h) => ({ password: h.password, lastUsedDate: h.lastUsedDate }))
      .sort((a, b) => b.lastUsedDate.localeCompare(a.lastUsedDate)),
  };
}

function customFieldFrom(field: FieldView): CustomField {
  const type = field.type === 1 || field.type === 2 || field.type === 3 ? field.type : 0;
  return { name: field.name ?? "", value: field.value ?? null, type };
}

function loginFrom(login: LoginView): LoginDetail {
  return {
    username: emptyToNull(login.username),
    password: emptyToNull(login.password),
    totp: emptyToNull(login.totp),
    uris: (login.uris ?? [])
      .filter((u) => u.uri != null)
      .map((u) => ({ uri: u.uri ?? "", match: u.match ?? null })),
    hasPasskey: (login.fido2Credentials?.length ?? 0) > 0,
  };
}

export function cardFrom(
  card: CardView,
  locked: boolean,
  legacy: boolean,
  last6?: string,
): CardDetail {
  const hidden = locked || legacy;
  return {
    cardholderName: emptyToNull(card.cardholderName),
    brand: emptyToNull(card.brand),
    expMonth: hidden ? null : emptyToNull(card.expMonth),
    expYear: hidden ? null : emptyToNull(card.expYear),
    number: hidden ? null : emptyToNull(card.number),
    code: hidden ? null : emptyToNull(card.code),
    locked: hidden ? { last4: cardLast4(last6 ?? card.number), legacy } : null,
  };
}

const IDENTITY_KEYS = [
  "title",
  "firstName",
  "middleName",
  "lastName",
  "company",
  "email",
  "phone",
  "username",
  "address1",
  "address2",
  "address3",
  "city",
  "state",
  "postalCode",
  "country",
  "ssn",
  "passportNumber",
  "licenseNumber",
] as const satisfies readonly (keyof IdentityDetail & keyof IdentityView)[];

function identityFrom(identity: IdentityView): IdentityDetail {
  const out = {} as IdentityDetail;
  for (const key of IDENTITY_KEYS) {
    out[key] = emptyToNull(identity[key]);
  }
  return out;
}

function undef(value: string | null | undefined): string | undefined {
  return value == null || value === "" ? undefined : value;
}

/**
 * The type-specific part of a save. For logins the original view's data the UI does not edit
 * (passkeys, autofill-on-load, password date) is kept. Cards are built by the caller (second password).
 */
export function typeFromDraft(
  draft: ItemDraft,
  original: CipherView | null,
  card: CardView | null,
): CipherViewType {
  switch (draft.type) {
    case "login": {
      const login = draft.login;
      const previous = original?.login;
      return {
        login: {
          ...previous,
          username: undef(login?.username),
          password: undef(login?.password),
          totp: undef(login?.totp),
          // Checksums are recomputed by the SDK when the URI changes; a stale one would not match.
          uris: (login?.uris ?? [])
            .filter((u) => u.uri.trim() !== "")
            .map((u) => ({ uri: u.uri.trim(), match: u.match ?? undefined })),
        },
      };
    }
    case "card":
      return { card: card ?? {} };
    case "identity": {
      const identity: IdentityView = {};
      for (const key of IDENTITY_KEYS) {
        identity[key] = undef(draft.identity?.[key]);
      }
      return { identity };
    }
    case "note":
      return { secureNote: { type: 0 } };
  }
}

/**
 * Custom fields from the draft. Linked fields cannot be made here; an existing one keeps its link by
 * name. The second-password envelope is never taken from the draft.
 */
export function fieldsFromDraft(draft: ItemDraft, original: CipherView | null): FieldView[] {
  const originalLinked = (original?.fields ?? []).filter((f) => f.type === 3);
  const out: FieldView[] = [];
  for (const field of withoutLegacyCardLockField(draft.fields)) {
    if (field.type === 3) {
      const index = originalLinked.findIndex((f) => (f.name ?? "") === field.name);
      const link = index >= 0 ? originalLinked.splice(index, 1)[0] : null;
      if (link != null) {
        out.push({ name: link.name, value: undefined, type: 3, linkedId: link.linkedId });
      }
      continue;
    }
    out.push({ name: field.name, value: field.value ?? undefined, type: field.type });
  }
  return out;
}
