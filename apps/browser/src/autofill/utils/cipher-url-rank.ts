import { parse } from "tldts";

import { punycodeToUnicode } from "@bitwarden/common/autofill/utils/punycode";
import {
  UriMatchStrategy,
  UriMatchStrategySetting,
} from "@bitwarden/common/models/domain/domain-service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { CipherType } from "@bitwarden/common/vault/enums";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";

/**
 * How closely a matching cipher belongs to the page. Lower is closer. Matching (whether a cipher
 * qualifies at all) is unchanged; the rank only orders and gates the ciphers that already match.
 */
export const CipherUrlRank = Object.freeze({
  /** Saved for this host (www-insensitive, same or no explicit port), or an explicit Host/Exact/StartsWith URI. */
  ThisSite: 1,
  /** Saved for a parent domain of the page host, or a regular expression URI. */
  ParentDomain: 2,
  /** Matches through the equivalent-domains list. */
  EquivalentDomain: 3,
  /** Saved for a sibling, cousin or child host of the same domain, or another explicit port. */
  OtherSubdomain: 4,
} as const);
export type CipherUrlRank = (typeof CipherUrlRank)[keyof typeof CipherUrlRank];

/** A cipher's rank, and the saved host of the URI that gave it (for display), when it has one. */
export type CipherUrlRankDetail = {
  rank: CipherUrlRank;
  host?: string;
};

/** What a ranking needs besides the cipher and the page. Both are optional. */
export type CipherUrlRankContext = {
  /**
   * The page's equivalent domains (`DomainSettingsService.getUrlEquivalentDomains`). Never
   * mutated. Without it, a cipher that matches only through an equivalent domain ranks 4.
   */
  equivalentDomains?: ReadonlySet<string>;
  /** The resolved default URI match strategy, used by URIs without their own. Defaults to Domain. */
  defaultMatch?: UriMatchStrategySetting;
};

/** The host, hostname without one leading `www.`, and explicit port of a URL-like string. */
type ParsedHost = { host: string; hostname: string; port: string };

const ipv4Pattern = /^\d{1,3}(\.\d{1,3}){3}$/;

function parseHost(uri: string): ParsedHost | null {
  const trimmed = uri.trim();
  // `Utils.getUrl` only assumes http:// when the string has a dot, so "localhost:3000" needs help.
  const url =
    Utils.getUrl(trimmed) ?? (trimmed.includes("://") ? null : Utils.getUrl(`http://${trimmed}`));
  if (url == null || !url.hostname) {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  return {
    host: url.host.toLowerCase(),
    hostname: hostname.startsWith("www.") ? hostname.slice(4) : hostname,
    port: url.port,
  };
}

function sameDomain(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) {
    return false;
  }
  return a === b || punycodeToUnicode(a) === punycodeToUnicode(b);
}

function displayHost(parsed: ParsedHost | null): string | undefined {
  if (parsed == null) {
    return undefined;
  }
  const separator = parsed.host.lastIndexOf(":");
  const hasPort = parsed.port !== "" && separator > -1;
  const hostname = hasPort ? parsed.host.slice(0, separator) : parsed.host;
  const unicode = punycodeToUnicode(hostname);
  return hasPort ? `${unicode}:${parsed.port}` : unicode;
}

/** Ranks one URI that is known to match the page under `strategy`. */
function rankMatchedUri(
  uri: string,
  strategy: UriMatchStrategySetting,
  page: ParsedHost | null,
  pageDomain: string | null,
): CipherUrlRankDetail {
  const saved = parseHost(uri);
  const host = displayHost(saved);

  if (
    strategy === UriMatchStrategy.Host ||
    strategy === UriMatchStrategy.Exact ||
    strategy === UriMatchStrategy.StartsWith
  ) {
    return { rank: CipherUrlRank.ThisSite, host };
  }
  if (strategy === UriMatchStrategy.RegularExpression) {
    return { rank: CipherUrlRank.ParentDomain, host };
  }

  // Domain (or Never overridden to Domain).
  if (page == null) {
    // No page host to compare with: keep the old, unranked order.
    return { rank: CipherUrlRank.ThisSite, host };
  }
  if (saved == null) {
    return { rank: CipherUrlRank.OtherSubdomain, host };
  }
  if (!sameDomain(Utils.getDomain(uri), pageDomain)) {
    return { rank: CipherUrlRank.EquivalentDomain, host };
  }

  const portMatches = saved.port === "" || saved.port === page.port;
  if (!portMatches) {
    return { rank: CipherUrlRank.OtherSubdomain, host };
  }
  if (saved.hostname === page.hostname) {
    return { rank: CipherUrlRank.ThisSite, host };
  }
  const pageIsIp = ipv4Pattern.test(page.hostname) || page.hostname.startsWith("[");
  if (!pageIsIp && page.hostname.endsWith(`.${saved.hostname}`)) {
    return { rank: CipherUrlRank.ParentDomain, host };
  }
  return { rank: CipherUrlRank.OtherSubdomain, host };
}

/**
 * Ranks a cipher against the page URL and returns the saved host of its best URI.
 *
 * Only the URIs that match the page count; the cipher takes the best rank among them. A login
 * with no matching URI (no URIs, or matched only through equivalents the caller did not pass)
 * ranks 4. Non-login ciphers rank 1, so a comparator over a mixed list stays transitive.
 */
export function rankCipherDetailForUrl(
  cipher: CipherViewLike,
  pageUrl: string,
  context: CipherUrlRankContext = {},
): CipherUrlRankDetail {
  if (CipherViewLikeUtils.getType(cipher) !== CipherType.Login) {
    return { rank: CipherUrlRank.ThisSite };
  }

  const defaultMatch = context.defaultMatch ?? UriMatchStrategy.Domain;
  const page = pageUrl ? parseHost(pageUrl) : null;
  const pageDomain = pageUrl ? Utils.getDomain(pageUrl) : null;
  let best: CipherUrlRankDetail | undefined;

  const uris = CipherViewLikeUtils.getLogin(cipher)?.uris;
  for (const loginUri of Array.isArray(uris) ? uris : []) {
    if (!loginUri?.uri) {
      continue;
    }
    const strategy = loginUri.match ?? defaultMatch;
    const view = new LoginUriView();
    view.uri = loginUri.uri;
    view.match = strategy;
    // `matchesUri` adds the page domain to the set it is given, so it always gets a fresh copy.
    if (!view.matchesUri(pageUrl, new Set(context.equivalentDomains ?? []), defaultMatch)) {
      continue;
    }

    const detail = rankMatchedUri(loginUri.uri, strategy, page, pageDomain);
    if (best == null || detail.rank < best.rank) {
      best = detail;
    }
    if (best.rank === CipherUrlRank.ThisSite) {
      break;
    }
  }

  return best ?? { rank: CipherUrlRank.OtherSubdomain };
}

/** {@link rankCipherDetailForUrl} without the host. */
export function rankCipherForUrl(
  cipher: CipherViewLike,
  pageUrl: string,
  equivalentDomains?: ReadonlySet<string>,
  defaultMatch?: UriMatchStrategySetting,
): CipherUrlRank {
  return rankCipherDetailForUrl(cipher, pageUrl, { equivalentDomains, defaultMatch }).rank;
}

/** Orders ranks ascending (1 first). */
export function compareCipherUrlRanks(a: CipherUrlRank, b: CipherUrlRank): number {
  return a - b;
}

/**
 * Returns a copy of `ciphers` ordered by rank, keeping the incoming order within a rank. Sort
 * the input by last used and name first.
 */
export function sortByCipherUrlRank<C>(
  ciphers: readonly C[],
  rankOf: (cipher: C) => CipherUrlRank,
): C[] {
  return ciphers
    .map((cipher, index) => ({ cipher, index, rank: rankOf(cipher) }))
    .sort((a, b) => compareCipherUrlRanks(a.rank, b.rank) || a.index - b.index)
    .map(({ cipher }) => cipher);
}

/** The page URL's registrable domain for the "Other … sites" heading (the hostname for IPs and localhost). */
export function headingDomainForUrl(pageUrl: string): string | undefined {
  const domain = Utils.getDomain(pageUrl);
  return domain ? punycodeToUnicode(domain) : undefined;
}

/** The i18n keys of the "Other … sites" heading. */
export type OtherSitesHeadingKey = "otherSitesOnDomain" | "otherPortsOnHost";

/**
 * The i18n key of the "Other … sites" heading. On an IP address or localhost the logins under it
 * differ from the page by port, not by site, so it reads "Other ports on 127.0.0.1".
 */
export function otherSitesHeadingKey(pageUrl: string): OtherSitesHeadingKey {
  let hostname: string | null = null;
  let isIp = false;
  try {
    const parsed = parse(pageUrl);
    hostname = parsed.hostname?.toLowerCase() ?? null;
    isIp = !!parsed.isIp;
  } catch {
    return "otherSitesOnDomain";
  }
  return isIp || hostname === "localhost" || !!hostname?.endsWith(".localhost")
    ? "otherPortsOnHost"
    : "otherSitesOnDomain";
}

/** The fields of a cipher that automatic selection reads. */
type AutomaticFillCandidate = {
  localData?: { lastUsedDate?: number; lastLaunched?: number };
};

/**
 * The ciphers an automatic (page-load) fill may choose from: never rank 4, and only the best rank
 * present among 1-3. Keeps the incoming order.
 */
export function automaticFillCandidates<C>(
  ranked: readonly { cipher: C; rank: CipherUrlRank }[],
): C[] {
  const eligible = ranked.filter(({ rank }) => rank !== CipherUrlRank.OtherSubdomain);
  if (eligible.length === 0) {
    return [];
  }
  const bestRank = Math.min(...eligible.map(({ rank }) => rank));
  return eligible.filter(({ rank }) => rank === bestRank).map(({ cipher }) => cipher);
}

/** The most recently launched candidate, if any was launched. */
export function lastLaunchedCandidate<C extends AutomaticFillCandidate>(
  candidates: readonly C[],
): C | undefined {
  let best: C | undefined;
  for (const candidate of candidates) {
    const launched = candidate.localData?.lastLaunched;
    if (launched && (best == null || launched > (best.localData?.lastLaunched ?? 0))) {
      best = candidate;
    }
  }
  return best;
}

/**
 * The most recently used candidate. When none was ever used, the only candidate, or nothing when
 * there are two or more (an automatic fill does not guess).
 */
export function lastUsedCandidate<C extends AutomaticFillCandidate>(
  candidates: readonly C[],
): C | undefined {
  let best: C | undefined;
  for (const candidate of candidates) {
    const used = candidate.localData?.lastUsedDate;
    if (used && (best == null || used > (best.localData?.lastUsedDate ?? 0))) {
      best = candidate;
    }
  }
  if (best) {
    return best;
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}
