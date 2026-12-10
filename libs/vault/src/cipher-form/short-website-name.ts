import { Utils } from "@bitwarden/common/platform/misc/utils";

/**
 * The shortest readable name for a website: its host name without "www.", the scheme, the port and
 * the path ("https://www.github.com/login" gives "github.com", "vault.example.com:8443" gives
 * "vault.example.com"). Subdomains are kept, since they often hold different accounts.
 * Returns `null` when the value is not a website.
 */
export function shortWebsiteName(uri: string | null | undefined): string | null {
  if (uri == null || uri.trim() === "") {
    return null;
  }
  const host = Utils.getHostname(uri.trim());
  if (host == null || host === "" || (!host.includes(".") && host !== "localhost")) {
    return null;
  }
  return host.replace(/^www\./i, "");
}
