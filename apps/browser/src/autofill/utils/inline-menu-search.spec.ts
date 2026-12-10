import {
  UriMatchStrategy,
  UriMatchStrategySetting,
} from "@bitwarden/common/models/domain/domain-service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";

import {
  pageHostForDisplay,
  pageOriginForUri,
  savedHostForCipher,
  searchCiphersForInlineMenu,
} from "./inline-menu-search";

function login(
  id: string,
  name: string,
  uris: (string | [string, UriMatchStrategySetting])[] = [],
  overrides: Partial<CipherView> = {},
): CipherView {
  const cipher = new CipherView();
  cipher.id = id;
  cipher.name = name;
  cipher.type = CipherType.Login;
  cipher.login = new LoginView();
  cipher.login.username = `${id}-user`;
  cipher.login.uris = uris.map((entry) => {
    const loginUri = new LoginUriView();
    if (Array.isArray(entry)) {
      loginUri.uri = entry[0];
      loginUri.match = entry[1];
    } else {
      loginUri.uri = entry;
    }
    return loginUri;
  });
  return Object.assign(cipher, overrides);
}

function card(id: string, name: string): CipherView {
  const cipher = new CipherView();
  cipher.id = id;
  cipher.name = name;
  cipher.type = CipherType.Card;
  cipher.card = new CardView();
  cipher.card.number = "4111111111111111";
  return cipher;
}

const byName = (a: CipherView, b: CipherView) => a.name.localeCompare(b.name);

describe("searchCiphersForInlineMenu", () => {
  const options = {
    types: [CipherType.Login],
    pageMatchIds: [] as string[],
    pageDomain: "example.com",
    compare: byName,
  };

  it("matches every term against the name, the username and the saved hostnames", () => {
    const ciphers = [
      login("a", "GitHub work", ["https://github.com"]),
      login("b", "Personal", ["https://gitlab.com"]),
      login("c", "Mail", ["https://mail.example.org"]),
    ];

    expect(searchCiphersForInlineMenu(ciphers, "git", options).ids).toEqual(["a", "b"]);
    expect(searchCiphersForInlineMenu(ciphers, "work git", options).ids).toEqual(["a"]);
    expect(searchCiphersForInlineMenu(ciphers, "c-user", options).ids).toEqual(["c"]);
  });

  it("puts name matches before items that match only by website", () => {
    const ciphers = [
      login("fidelity", "Fidelity", ["https://digital.fidelity.com"]),
      login("github", "GitHub", ["https://github.com"]),
    ];

    expect(searchCiphersForInlineMenu(ciphers, "git", options).ids).toEqual(["github", "fidelity"]);
  });

  it("orders page matches, then the page's domain, then the rest", () => {
    const ciphers = [
      login("other", "Example other", ["https://other.test"]),
      login("sibling", "Example sibling", [["https://vault.example.com", UriMatchStrategy.Host]]),
      login("page-2", "Example page 2", ["https://example.com"]),
      login("page-1", "Example page 1", ["https://example.com"]),
    ];

    const result = searchCiphersForInlineMenu(ciphers, "example", {
      ...options,
      pageMatchIds: ["page-1", "page-2"],
    });

    expect(result.ids).toEqual(["page-1", "page-2", "sibling", "other"]);
  });

  it("suggests only page matches and items on the page's domain for a blank query", () => {
    const ciphers = [
      login("other", "Other", ["https://other.test"]),
      login("sibling", "Sibling", [["https://vault.example.com", UriMatchStrategy.Host]]),
      login("never", "Never", [["https://never.example.com", UriMatchStrategy.Never]]),
      login("page", "Page", ["https://example.com"]),
    ];

    const result = searchCiphersForInlineMenu(ciphers, "  ", {
      ...options,
      pageMatchIds: ["page"],
    });

    expect(result.ids).toEqual(["page", "sibling"]);
  });

  it("leaves out deleted, archived and other-type items, and logins without TOTP on a TOTP field", () => {
    const withTotp = login("totp", "Item totp");
    withTotp.login.totp = "otpauth://totp/x?secret=ABC";
    const ciphers = [
      login("deleted", "Item deleted", [], { deletedDate: new Date() }),
      login("archived", "Item archived", [], { archivedDate: new Date() }),
      card("card", "Item card"),
      login("plain", "Item plain"),
      withTotp,
    ];

    expect(searchCiphersForInlineMenu(ciphers, "item", options).ids).toEqual(["plain", "totp"]);
    expect(
      searchCiphersForInlineMenu(ciphers, "item", { ...options, requireTotp: true }).ids,
    ).toEqual(["totp"]);
    expect(
      searchCiphersForInlineMenu(ciphers, "item", { ...options, types: [CipherType.Card] }).ids,
    ).toEqual(["card"]);
  });

  it("caps the results and reports that more matched", () => {
    const ciphers = Array.from({ length: 5 }, (_, index) => login(`id-${index}`, `Item ${index}`));

    expect(searchCiphersForInlineMenu(ciphers, "item", { ...options, limit: 3 })).toEqual({
      ids: ["id-0", "id-1", "id-2"],
      hasMore: true,
    });
    expect(searchCiphersForInlineMenu(ciphers, "item", { ...options, limit: 5 }).hasMore).toBe(
      false,
    );
  });
});

describe("savedHostForCipher", () => {
  it("returns the host of the first website URI, with its port, in Unicode", () => {
    expect(
      savedHostForCipher(
        login("a", "A", ["androidapp://com.example", "http://xn--bcher-kva.example:8080/login"]),
      ),
    ).toBe("bücher.example:8080");
  });

  it("skips URIs set to Never and returns nothing without a website", () => {
    expect(
      savedHostForCipher(login("a", "A", [["https://never.example", UriMatchStrategy.Never]])),
    ).toBeUndefined();
    expect(savedHostForCipher(login("b", "B"))).toBeUndefined();
  });
});

describe("pageOriginForUri", () => {
  it("returns scheme, host and port without path or query", () => {
    expect(pageOriginForUri("https://rates.example.com/login?next=%2F#top")).toBe(
      "https://rates.example.com",
    );
    expect(pageOriginForUri("http://localhost:3000/a")).toBe("http://localhost:3000");
  });

  it("returns nothing for other schemes", () => {
    expect(pageOriginForUri("file:///tmp/a.html")).toBeUndefined();
    expect(pageOriginForUri("not a url")).toBeUndefined();
    expect(pageOriginForUri(undefined)).toBeUndefined();
  });
});

describe("pageHostForDisplay", () => {
  it("keeps punycode so lookalike domains stand out", () => {
    expect(pageHostForDisplay("https://xn--pple-43d.com/login")).toBe("xn--pple-43d.com");
    expect(pageHostForDisplay("http://rates.example.com:8811/")).toBe("rates.example.com:8811");
  });
});
