import { CipherType } from "../enums/cipher-type";

// Only display fields. Both the SDK list view and the decrypted login expose these.
interface LabelLogin {
  username?: string | null;
  uris?: readonly { uri?: string | null }[] | null;
  fido2Credentials?:
    | readonly {
        rpId?: string | null;
        rpName?: string | null;
        userName?: string | null;
      }[]
    | null;
  hasFido2?: boolean;
}

interface LabelInput {
  name?: string | null;
  type: number;
  login?: LabelLogin | null;
  hasPassword?: boolean;
  /** A matching saved host takes precedence over the first URI for multi-site logins. */
  savedHost?: string | null;
  /** Existing formatted detail for non-login items, including masked cards. */
  subtitle?: string | null;
}

const types: Record<CipherType, [string, string]> = {
  [CipherType.Login]: ["typeLogin", "Login"],
  [CipherType.SecureNote]: ["typeNote", "Note"],
  [CipherType.Card]: ["typeCard", "Card"],
  [CipherType.Identity]: ["typeIdentity", "Identity"],
  [CipherType.SshKey]: ["typeSshKey", "SSH key"],
  [CipherType.BankAccount]: ["typeBankAccount", "Bank account"],
  [CipherType.DriversLicense]: ["typeDriversLicense", "Driver's license"],
  [CipherType.Passport]: ["typePassport", "Passport"],
};

function savedHostname(login?: LabelLogin | null): string | undefined {
  for (const entry of login?.uris ?? []) {
    const uri = entry?.uri?.trim();
    if (!uri || /^(?:data|about|file|javascript|mailto):/i.test(uri)) {
      continue;
    }
    try {
      const url = new URL(uri.includes("://") ? uri : "https://" + uri);
      if (url.hostname) {
        return url.hostname;
      }
    } catch {
      // A match pattern or invalid URI may precede a usable address.
    }
  }
}

/** Display only. Never write the inferred name or passkey username back to the item. */
export function cipherLabel(input: LabelInput, translate?: (key: string) => string) {
  const login = input.login;
  const passkey = login?.fido2Credentials?.[0];
  let name =
    input.name?.trim() ||
    input.savedHost?.trim() ||
    savedHostname(login) ||
    passkey?.rpId?.trim() ||
    passkey?.rpName?.trim();

  if (!name) {
    const [key, fallback] =
      (passkey || login?.hasFido2) && !input.hasPassword
        ? ["typePasskey", "Passkey"]
        : (types[input.type as CipherType] ?? ["item", "Item"]);
    name = translate?.(key) || fallback;
  }
  const subtitle =
    input.type === CipherType.Login
      ? login?.username?.trim() || passkey?.userName?.trim()
      : input.subtitle?.trim();
  return { name, subtitle: subtitle && subtitle !== name ? subtitle : "" };
}
