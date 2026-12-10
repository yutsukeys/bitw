import { shortWebsiteName } from "./short-website-name";

describe("shortWebsiteName", () => {
  it.each([
    ["https://www.github.com/login", "github.com"],
    ["github.com", "github.com"],
    ["https://vault.example.com:8443/#/login", "vault.example.com"],
    ["http://drop.lvh.me:8811/", "drop.lvh.me"],
    ["http://localhost:3000", "localhost"],
    ["http://192.168.1.5:8080/", "192.168.1.5"],
  ])("%s gives %s", (uri, name) => {
    expect(shortWebsiteName(uri)).toBe(name);
  });

  it.each([null, undefined, "", "   ", "not a website"])("gives null for %p", (uri) => {
    expect(shortWebsiteName(uri)).toBeNull();
  });
});
