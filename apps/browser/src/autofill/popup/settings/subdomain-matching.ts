import {
  UriMatchStrategy,
  UriMatchStrategySetting,
} from "@bitwarden/common/models/domain/domain-service";

/**
 * The "Subdomains" choice in Settings > Autofill. It is a plain-language view of the default URI
 * match strategy: the two named choices map onto Base domain and Host, and any other default reads
 * as Custom (changed only through the advanced "Default URI match detection" select).
 */
export const SubdomainMatching = Object.freeze({
  /** Base domain, with ciphers for the exact subdomain listed (and filled) first. */
  PreferExact: "preferExact",
  /** Host: each subdomain only matches its own logins. */
  Separate: "separate",
  /** Starts with, Exact, Regular expression or Never. */
  Custom: "custom",
} as const);
export type SubdomainMatching = (typeof SubdomainMatching)[keyof typeof SubdomainMatching];

/** The Subdomains choice a default URI match strategy reads as. `null` (unset) is Base domain. */
export function subdomainMatchingForStrategy(
  strategy: UriMatchStrategySetting | null | undefined,
): SubdomainMatching {
  if (strategy == null || strategy === UriMatchStrategy.Domain) {
    return SubdomainMatching.PreferExact;
  }
  if (strategy === UriMatchStrategy.Host) {
    return SubdomainMatching.Separate;
  }
  return SubdomainMatching.Custom;
}

/** The default URI match strategy a Subdomains choice stores. Custom stores nothing new. */
export function strategyForSubdomainMatching(
  choice: SubdomainMatching,
): UriMatchStrategySetting | undefined {
  switch (choice) {
    case SubdomainMatching.PreferExact:
      return UriMatchStrategy.Domain;
    case SubdomainMatching.Separate:
      return UriMatchStrategy.Host;
    default:
      return undefined;
  }
}
