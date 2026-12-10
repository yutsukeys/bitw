import {
  UriMatchStrategy,
  UriMatchStrategySetting,
} from "@bitwarden/common/models/domain/domain-service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { CipherListView } from "@bitwarden/sdk-internal";

import {
  automaticFillCandidates,
  CipherUrlRank,
  headingDomainForUrl,
  lastLaunchedCandidate,
  lastUsedCandidate,
  otherSitesHeadingKey,
  rankCipherDetailForUrl,
  rankCipherForUrl,
  sortByCipherUrlRank,
} from "./cipher-url-rank";

type UriSpec = string | { uri: string; match: UriMatchStrategySetting };

function login(...uris: UriSpec[]): CipherView {
  const cipher = new CipherView();
  cipher.type = CipherType.Login;
  cipher.login = new LoginView();
  cipher.login.uris = uris.map((spec) => {
    const view = new LoginUriView();
    if (typeof spec === "string") {
      view.uri = spec;
    } else {
      view.uri = spec.uri;
      view.match = spec.match;
    }
    return view;
  });
  return cipher;
}

describe("rankCipherForUrl", () => {
  describe("Domain matching (the default)", () => {
    it.each([
      // [page, saved uri, rank]
      ["https://vault.yutsukey.com/#/login", "https://vault.yutsukey.com", CipherUrlRank.ThisSite],
      ["https://vault.yutsukey.com/", "vault.yutsukey.com", CipherUrlRank.ThisSite],
      ["https://vault.yutsukey.com/", "https://yutsukey.com", CipherUrlRank.ParentDomain],
      ["https://vault.yutsukey.com/", "https://www.yutsukey.com", CipherUrlRank.ParentDomain],
      ["https://vault.yutsukey.com/", "https://drop.yutsukey.com", CipherUrlRank.OtherSubdomain],
      ["https://yutsukey.com/", "https://login.yutsukey.com", CipherUrlRank.OtherSubdomain],
      ["https://www.example.com/", "https://example.com/login", CipherUrlRank.ThisSite],
      ["https://example.com/", "https://www.example.com", CipherUrlRank.ThisSite],
      ["https://WWW.Example.com/", "https://example.COM", CipherUrlRank.ThisSite],
      ["https://www.a.example.com/", "https://a.example.com", CipherUrlRank.ThisSite],
      ["https://m.facebook.com/", "https://www.facebook.com", CipherUrlRank.ParentDomain],
      ["https://www.facebook.com/", "https://m.facebook.com", CipherUrlRank.OtherSubdomain],
      // multi-level subdomains
      ["https://a.b.example.com/", "https://b.example.com", CipherUrlRank.ParentDomain],
      ["https://a.b.example.com/", "https://example.com", CipherUrlRank.ParentDomain],
      ["https://a.b.example.com/", "https://c.b.example.com", CipherUrlRank.OtherSubdomain],
      ["https://a.b.example.com/", "https://x.a.b.example.com", CipherUrlRank.OtherSubdomain],
      ["https://b.example.com/", "https://a.b.example.com", CipherUrlRank.OtherSubdomain],
      // public suffixes with two labels
      ["https://shop.example.co.uk/", "https://example.co.uk", CipherUrlRank.ParentDomain],
      ["https://shop.example.co.uk/", "https://shop.example.co.uk", CipherUrlRank.ThisSite],
      ["https://shop.example.co.uk/", "https://mail.example.co.uk", CipherUrlRank.OtherSubdomain],
      // private suffixes: each user is its own registrable domain
      ["https://me.github.io/app", "https://me.github.io", CipherUrlRank.ThisSite],
      ["https://docs.me.github.io/", "https://me.github.io", CipherUrlRank.ParentDomain],
      // ports
      ["http://vault.lvh.me:8811/", "http://vault.lvh.me:8811/", CipherUrlRank.ThisSite],
      ["http://vault.lvh.me:8811/", "http://vault.lvh.me/", CipherUrlRank.ThisSite],
      ["http://vault.lvh.me:8811/", "http://lvh.me:8811/", CipherUrlRank.ParentDomain],
      ["http://vault.lvh.me:8811/", "http://lvh.me:9000/", CipherUrlRank.OtherSubdomain],
      ["http://vault.lvh.me:8811/", "http://drop.lvh.me:8811/", CipherUrlRank.OtherSubdomain],
      ["https://x.com/", "https://x.com:443/", CipherUrlRank.ThisSite],
      ["https://x.com/", "https://x.com:8443/", CipherUrlRank.OtherSubdomain],
      // IPs and localhost
      ["http://192.168.1.5:8080/", "http://192.168.1.5:8080", CipherUrlRank.ThisSite],
      ["http://192.168.1.5:8080/", "http://192.168.1.5:9000", CipherUrlRank.OtherSubdomain],
      ["http://192.168.1.5:8080/", "http://192.168.1.5", CipherUrlRank.ThisSite],
      ["http://localhost:3000/", "http://localhost:3000/login", CipherUrlRank.ThisSite],
      ["http://localhost:3000/", "http://localhost:5173", CipherUrlRank.OtherSubdomain],
      ["http://localhost:3000/", "localhost:3000", CipherUrlRank.ThisSite],
      ["http://localhost:3000/", "http://localhost", CipherUrlRank.ThisSite],
    ])("ranks %s with a login for %s as %s", (page, uri, rank) => {
      expect(rankCipherForUrl(login(uri), page)).toBe(rank);
    });

    it("does not rank a cipher whose URI does not match the page as matching", () => {
      expect(rankCipherForUrl(login("https://other.com"), "https://vault.yutsukey.com")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
      expect(rankCipherForUrl(login("https://me.github.io"), "https://you.github.io")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
    });

    it("compares unicode and punycode hosts as the same site", () => {
      expect(rankCipherForUrl(login("https://xn--0zwm56d.com"), "https://测试.com/")).toBe(
        CipherUrlRank.ThisSite,
      );
    });
  });

  describe("equivalent domains", () => {
    const equivalentDomains: ReadonlySet<string> = new Set(["google.com", "youtube.com"]);

    it("ranks a login matched through the equivalent-domains list as 3", () => {
      expect(
        rankCipherForUrl(login("https://google.com"), "https://youtube.com/", equivalentDomains),
      ).toBe(CipherUrlRank.EquivalentDomain);
      expect(
        rankCipherForUrl(
          login("https://accounts.google.com"),
          "https://www.youtube.com/",
          equivalentDomains,
        ),
      ).toBe(CipherUrlRank.EquivalentDomain);
    });

    it("ranks an equivalent-domain login 4 when the caller passes no equivalents", () => {
      expect(rankCipherForUrl(login("https://google.com"), "https://youtube.com/")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
    });

    it("does not mutate the equivalent-domains set", () => {
      const domains = new Set(["google.com"]);
      rankCipherForUrl(login("https://google.com"), "https://youtube.com/", domains);
      rankCipherForUrl(login("https://other.org"), "https://other.org/", domains);
      expect([...domains]).toEqual(["google.com"]);
    });
  });

  describe("per-URI match strategies", () => {
    const page = "https://vault.yutsukey.com/login?x=1";

    it.each([
      [UriMatchStrategy.Host, "https://vault.yutsukey.com", CipherUrlRank.ThisSite],
      [UriMatchStrategy.Exact, page, CipherUrlRank.ThisSite],
      [UriMatchStrategy.StartsWith, "https://vault.yutsukey.com/login", CipherUrlRank.ThisSite],
      [UriMatchStrategy.RegularExpression, "yutsukey\\.com", CipherUrlRank.ParentDomain],
      [UriMatchStrategy.Domain, "https://drop.yutsukey.com", CipherUrlRank.OtherSubdomain],
    ])("strategy %s with %s ranks %s", (match, uri, rank) => {
      expect(rankCipherForUrl(login({ uri, match }), page)).toBe(rank);
    });

    it("ignores URIs that do not match under their own strategy", () => {
      // Host on a sibling does not match; the Domain sibling URI decides.
      const cipher = login(
        { uri: "https://drop.yutsukey.com", match: UriMatchStrategy.Host },
        { uri: "https://rates.yutsukey.com", match: UriMatchStrategy.Domain },
      );
      expect(rankCipherForUrl(cipher, page)).toBe(CipherUrlRank.OtherSubdomain);
    });

    it("ignores Never URIs", () => {
      const cipher = login(
        { uri: "https://vault.yutsukey.com", match: UriMatchStrategy.Never },
        "https://drop.yutsukey.com",
      );
      expect(rankCipherForUrl(cipher, page)).toBe(CipherUrlRank.OtherSubdomain);
    });

    it("applies the default match strategy to URIs without their own", () => {
      expect(
        rankCipherForUrl(
          login("https://vault.yutsukey.com"),
          page,
          undefined,
          UriMatchStrategy.Host,
        ),
      ).toBe(CipherUrlRank.ThisSite);
      // Under a StartsWith default the parent URI matches only as a prefix of the page.
      expect(
        rankCipherForUrl(
          login("https://vault.yutsukey.com/login"),
          page,
          undefined,
          UriMatchStrategy.StartsWith,
        ),
      ).toBe(CipherUrlRank.ThisSite);
    });
  });

  describe("items with several URIs", () => {
    it("takes the best rank over the matching URIs", () => {
      const cipher = login(
        "https://drop.yutsukey.com",
        "https://unrelated.org",
        "https://vault.yutsukey.com",
      );
      expect(rankCipherForUrl(cipher, "https://vault.yutsukey.com/")).toBe(CipherUrlRank.ThisSite);
      expect(rankCipherForUrl(cipher, "https://drop.yutsukey.com/")).toBe(CipherUrlRank.ThisSite);
      expect(rankCipherForUrl(cipher, "https://rates.yutsukey.com/")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
    });

    it("does not let an unrelated URI raise the rank", () => {
      const cipher = login("https://drop.yutsukey.com", "https://unrelated.org");
      expect(rankCipherForUrl(cipher, "https://vault.yutsukey.com/")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
    });
  });

  describe("other cipher shapes", () => {
    it("ranks non-login ciphers 1", () => {
      const card = new CipherView();
      card.type = CipherType.Card;
      expect(rankCipherForUrl(card, "https://vault.yutsukey.com/")).toBe(CipherUrlRank.ThisSite);
    });

    it("ranks a login without URIs 4", () => {
      const cipher = login();
      expect(rankCipherForUrl(cipher, "https://vault.yutsukey.com/")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
      cipher.login.uris = null;
      expect(rankCipherForUrl(cipher, "https://vault.yutsukey.com/")).toBe(
        CipherUrlRank.OtherSubdomain,
      );
    });

    it("ranks list views the same way as full views", () => {
      const listView = {
        type: { login: { uris: [{ uri: "https://yutsukey.com", match: undefined }] } },
      } as unknown as CipherListView;
      expect(rankCipherForUrl(listView, "https://vault.yutsukey.com/")).toBe(
        CipherUrlRank.ParentDomain,
      );
    });
  });
});

describe("rankCipherDetailForUrl", () => {
  it("returns the saved host of the URI that gave the rank", () => {
    const cipher = login("https://drop.lvh.me:8811/login", "https://unrelated.org");
    expect(rankCipherDetailForUrl(cipher, "http://vault.lvh.me:8811/")).toEqual({
      rank: CipherUrlRank.OtherSubdomain,
      host: "drop.lvh.me:8811",
    });
  });

  it("shows unicode hosts", () => {
    expect(
      rankCipherDetailForUrl(login("https://a.xn--0zwm56d.com"), "https://b.测试.com"),
    ).toEqual({ rank: CipherUrlRank.OtherSubdomain, host: "a.测试.com" });
  });
});

describe("sortByCipherUrlRank", () => {
  it("orders by rank and keeps the incoming order within a rank", () => {
    const ranks: Record<string, CipherUrlRank> = { a: 4, b: 1, c: 2, d: 1, e: 4, f: 3 };
    expect(sortByCipherUrlRank(["a", "b", "c", "d", "e", "f"], (key) => ranks[key])).toEqual([
      "b",
      "d",
      "c",
      "f",
      "a",
      "e",
    ]);
  });

  it("does not change its input", () => {
    const input = ["x", "y"];
    sortByCipherUrlRank(input, (key) => (key === "x" ? 4 : 1));
    expect(input).toEqual(["x", "y"]);
  });
});

describe("headingDomainForUrl", () => {
  it.each([
    ["https://vault.yutsukey.com/x", "yutsukey.com"],
    ["https://a.b.example.co.uk/", "example.co.uk"],
    ["http://192.168.1.5:8080/", "192.168.1.5"],
    ["http://localhost:3000/", "localhost"],
  ])("%s → %s", (url, domain) => {
    expect(headingDomainForUrl(url)).toBe(domain);
  });
});

describe("otherSitesHeadingKey", () => {
  it.each([
    ["http://127.0.0.1:8812/", "otherPortsOnHost"],
    ["http://192.168.1.5/", "otherPortsOnHost"],
    ["http://[::1]:3000/", "otherPortsOnHost"],
    ["http://localhost:5173/", "otherPortsOnHost"],
    ["http://app.localhost:5173/", "otherPortsOnHost"],
    ["http://vault.lvh.me:8811/", "otherSitesOnDomain"],
    ["https://example.com/", "otherSitesOnDomain"],
  ])("%s → %s", (url, key) => {
    expect(otherSitesHeadingKey(url)).toBe(key);
  });
});

describe("automatic fill selection", () => {
  type C = { id: string; localData?: { lastUsedDate?: number; lastLaunched?: number } };
  const c = (id: string, lastUsedDate?: number, lastLaunched?: number): C => ({
    id,
    localData: { lastUsedDate, lastLaunched },
  });

  it("keeps only the best rank among 1-3 and never rank 4", () => {
    const vault = c("vault");
    const apex = c("apex");
    const drop = c("drop", 999);
    expect(
      automaticFillCandidates([
        { cipher: drop, rank: CipherUrlRank.OtherSubdomain },
        { cipher: apex, rank: CipherUrlRank.ParentDomain },
        { cipher: vault, rank: CipherUrlRank.ThisSite },
      ]),
    ).toEqual([vault]);
    expect(
      automaticFillCandidates([
        { cipher: drop, rank: CipherUrlRank.OtherSubdomain },
        { cipher: apex, rank: CipherUrlRank.ParentDomain },
      ]),
    ).toEqual([apex]);
    expect(automaticFillCandidates([{ cipher: drop, rank: CipherUrlRank.OtherSubdomain }])).toEqual(
      [],
    );
  });

  it("picks the most recently launched candidate", () => {
    expect(lastLaunchedCandidate([c("a", 5, 10), c("b", 1, 20), c("c")])?.id).toBe("b");
    expect(lastLaunchedCandidate([c("a", 5), c("b")])).toBeUndefined();
  });

  it("picks the most recently used candidate", () => {
    expect(lastUsedCandidate([c("a", 5), c("b", 9), c("c")])?.id).toBe("b");
    expect(lastUsedCandidate([c("a"), c("b", 1)])?.id).toBe("b");
  });

  it("fills a single never-used candidate but not a never-used tie", () => {
    expect(lastUsedCandidate([c("a")])?.id).toBe("a");
    expect(lastUsedCandidate([c("a"), c("b")])).toBeUndefined();
    expect(lastUsedCandidate([])).toBeUndefined();
  });
});
