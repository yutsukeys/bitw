import { UriMatchStrategy } from "@bitwarden/common/models/domain/domain-service";

import {
  strategyForSubdomainMatching,
  SubdomainMatching,
  subdomainMatchingForStrategy,
} from "./subdomain-matching";

describe("subdomain matching", () => {
  describe("subdomainMatchingForStrategy", () => {
    it.each([
      [null, SubdomainMatching.PreferExact],
      [undefined, SubdomainMatching.PreferExact],
      [UriMatchStrategy.Domain, SubdomainMatching.PreferExact],
      [UriMatchStrategy.Host, SubdomainMatching.Separate],
      [UriMatchStrategy.StartsWith, SubdomainMatching.Custom],
      [UriMatchStrategy.Exact, SubdomainMatching.Custom],
      [UriMatchStrategy.RegularExpression, SubdomainMatching.Custom],
      [UriMatchStrategy.Never, SubdomainMatching.Custom],
    ])("reads %s as %s", (strategy, expected) => {
      expect(subdomainMatchingForStrategy(strategy)).toBe(expected);
    });
  });

  describe("strategyForSubdomainMatching", () => {
    it("stores Base domain for 'prefer the exact subdomain'", () => {
      expect(strategyForSubdomainMatching(SubdomainMatching.PreferExact)).toBe(
        UriMatchStrategy.Domain,
      );
    });

    it("stores Host for 'treat subdomains as separate sites'", () => {
      expect(strategyForSubdomainMatching(SubdomainMatching.Separate)).toBe(UriMatchStrategy.Host);
    });

    it("stores nothing for Custom", () => {
      expect(strategyForSubdomainMatching(SubdomainMatching.Custom)).toBeUndefined();
    });
  });
});
