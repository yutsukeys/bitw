import { punycodeToUnicode } from "@bitwarden/common/autofill/utils/punycode";
import { UriMatchStrategy } from "@bitwarden/common/models/domain/domain-service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { CipherType } from "@bitwarden/common/vault/enums";
import { normalizeSearchQuery } from "@bitwarden/common/vault/services/search.service";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";

/** The longest query the inline menu search accepts. */
export const INLINE_MENU_SEARCH_MAX_QUERY_LENGTH = 128;

/** The most results the inline menu search shows. */
export const INLINE_MENU_SEARCH_LIMIT = 50;

export type InlineMenuSearchOptions<C> = {
  /** The cipher types the focused field can take. */
  types: readonly CipherType[];
  /** A TOTP field: only logins with a TOTP key. */
  requireTotp?: boolean;
  /** Ids of the ciphers that match the page, in the inline menu's order (rank, then last used). */
  pageMatchIds: readonly string[];
  /** The page's registrable domain. Items saved on it come right after the page matches. */
  pageDomain?: string | null;
  /** Orders the remaining items, e.g. `CipherService.sortCiphersByLastUsedThenName`. */
  compare: (a: C, b: C) => number;
  limit?: number;
};

export type InlineMenuSearchResult = {
  /** The ids to show, best first. At most `limit`. */
  ids: string[];
  /** More items matched than `ids` holds. */
  hasMore: boolean;
};

/** Whether the cipher can be searched and filled from the inline menu at all. */
function isSearchable<C extends CipherViewLike>(
  cipher: C,
  types: readonly CipherType[],
  requireTotp: boolean,
): boolean {
  if (
    CipherViewLikeUtils.isDeleted(cipher) ||
    CipherViewLikeUtils.isArchived(cipher) ||
    CipherViewLikeUtils.decryptionFailure(cipher) ||
    CipherViewLikeUtils.isRestricted(cipher)
  ) {
    return false;
  }

  const type = CipherViewLikeUtils.getType(cipher);
  if (!types.includes(type)) {
    return false;
  }
  if (type !== CipherType.Login) {
    return true;
  }

  const login = CipherViewLikeUtils.getLogin(cipher);
  if (requireTotp) {
    return !!login?.totp;
  }
  return true;
}

/** Every term of the query occurs in the name. */
function nameMatchesTerms<C extends CipherViewLike>(cipher: C, terms: string[]): boolean {
  const name = cipher.name ? normalizeSearchQuery(cipher.name.toLowerCase()) : "";
  return terms.length > 0 && terms.every((term) => name.includes(term));
}

/** Every term of the query occurs in the name, the subtitle or a saved hostname. */
function matchesTerms<C extends CipherViewLike>(cipher: C, terms: string[]): boolean {
  if (terms.length === 0) {
    return true;
  }

  const targets: string[] = [];
  if (cipher.name) {
    targets.push(cipher.name);
  }
  const subtitle = CipherViewLikeUtils.subtitle(cipher);
  if (subtitle) {
    targets.push(subtitle);
  }
  const uris = CipherViewLikeUtils.getLogin(cipher)?.uris;
  for (const loginUri of Array.isArray(uris) ? uris : []) {
    const hostname = loginUri?.uri ? CipherViewLikeUtils.getUriHostname(loginUri) : undefined;
    if (hostname) {
      targets.push(hostname);
    }
  }
  const normalized = targets.map((target) => normalizeSearchQuery(target.toLowerCase()));

  return terms.every((term) => normalized.some((target) => target.includes(term)));
}

/** Whether any saved URI of the cipher is on the page's registrable domain. */
function isOnPageDomain<C extends CipherViewLike>(cipher: C, pageDomain: string): boolean {
  const uris = CipherViewLikeUtils.getLogin(cipher)?.uris;
  return (Array.isArray(uris) ? uris : []).some((loginUri) => {
    if (!loginUri?.uri || loginUri.match === UriMatchStrategy.Never) {
      return false;
    }
    const domain = Utils.getDomain(loginUri.uri);
    return domain != null && domain === pageDomain;
  });
}

/**
 * Searches the vault for the inline menu: items the focused field can take whose name, subtitle
 * or saved hostname contain every term of the query. A blank query returns suggestions instead:
 * the page matches, then the items saved on the page's registrable domain.
 *
 * Order: page matches (in the inline menu's order), then items saved on the page's registrable
 * domain, then everything else. Within the last two groups, items whose name holds the query come
 * before items that match only by username or website, then `compare` (last used, then name).
 */
export function searchCiphersForInlineMenu<C extends CipherViewLike>(
  ciphers: readonly C[],
  query: string,
  options: InlineMenuSearchOptions<C>,
): InlineMenuSearchResult {
  const limit = options.limit ?? INLINE_MENU_SEARCH_LIMIT;
  const terms = normalizeSearchQuery(query.trim().toLowerCase()).split(/\s+/).filter(Boolean);
  const suggestionsOnly = terms.length === 0;
  const pageOrder = new Map(options.pageMatchIds.map((id, index) => [id, index]));
  const pageDomain = options.pageDomain || null;

  const pageMatches: { id: string; index: number }[] = [];
  const sameDomain: C[] = [];
  const others: C[] = [];
  for (const cipher of ciphers) {
    const id = CipherViewLikeUtils.getId(cipher);
    if (
      id == null ||
      !isSearchable(cipher, options.types, !!options.requireTotp) ||
      !matchesTerms(cipher, terms)
    ) {
      continue;
    }

    const pageIndex = pageOrder.get(id);
    if (pageIndex != null) {
      pageMatches.push({ id, index: pageIndex });
    } else if (pageDomain != null && isOnPageDomain(cipher, pageDomain)) {
      sameDomain.push(cipher);
    } else if (!suggestionsOnly) {
      others.push(cipher);
    }
  }

  const byNameThenCompare = (a: C, b: C) =>
    Number(!nameMatchesTerms(a, terms)) - Number(!nameMatchesTerms(b, terms)) ||
    options.compare(a, b);
  pageMatches.sort((a, b) => a.index - b.index);
  sameDomain.sort(byNameThenCompare);
  others.sort(byNameThenCompare);

  const ordered = [
    ...pageMatches.map(({ id }) => id),
    ...[...sameDomain, ...others].map((cipher) => CipherViewLikeUtils.getId(cipher) as string),
  ];
  return { ids: ordered.slice(0, limit), hasMore: ordered.length > limit };
}

/**
 * The host a login is saved for, for display: the first URI with a host that is not set to
 * Never, in Unicode, with its explicit port. Undefined when the login has no such URI.
 */
export function savedHostForCipher(cipher: CipherViewLike): string | undefined {
  const uris = CipherViewLikeUtils.getLogin(cipher)?.uris;
  for (const loginUri of Array.isArray(uris) ? uris : []) {
    if (!loginUri?.uri || loginUri.match === UriMatchStrategy.Never) {
      continue;
    }
    const url = Utils.getUrl(loginUri.uri);
    if (!url?.hostname || !url.protocol.startsWith("http")) {
      continue;
    }
    const hostname = punycodeToUnicode(url.hostname);
    return url.port ? `${hostname}:${url.port}` : hostname;
  }
  return undefined;
}

/**
 * The origin (scheme://host[:port], no path or query) of a page URL, for saving as a login URI.
 * Undefined for anything other than an http(s) page.
 */
export function pageOriginForUri(pageUrl: string | undefined): string | undefined {
  if (!pageUrl) {
    return undefined;
  }
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

/** The page host to show in the inline menu: ASCII (punycode), so lookalike domains stand out. */
export function pageHostForDisplay(pageUrl: string | undefined): string | undefined {
  if (!pageUrl) {
    return undefined;
  }
  try {
    const url = new URL(pageUrl);
    return url.host || undefined;
  } catch {
    return undefined;
  }
}
