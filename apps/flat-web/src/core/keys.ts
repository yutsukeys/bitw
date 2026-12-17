/**
 * Reading the account's key material out of server answers (token response, sync), in the shapes the
 * SDK's `initialize_user_crypto` takes. No cryptography happens here.
 */
import type {
  EncString,
  SignedPublicKey,
  V2UpgradeToken,
  Kdf,
  WrappedAccountCryptographicState,
} from "@bitwarden/sdk-internal";

import { normalizeEmail, prop } from "./util";

/** Everything needed to unlock offline with the master password. All of it is encrypted or public. */
export interface UnlockMaterial {
  kdf: Kdf;
  salt: string;
  /** The user key wrapped with the master key ("2." EncString). */
  wrappedUserKey: EncString;
  accountState: WrappedAccountCryptographicState | null;
  upgradeToken: V2UpgradeToken | null;
}

/** KDF settings from any of the shapes servers use: kdfSettings/Kdf objects or flat legacy fields. */
export function kdfFrom(source: unknown): Kdf | null {
  const type = num(prop(source, "kdfType") ?? prop(source, "kdf"));
  const iterations = num(prop(source, "iterations") ?? prop(source, "kdfIterations"));
  const memory = num(prop(source, "memory") ?? prop(source, "kdfMemory"));
  const parallelism = num(prop(source, "parallelism") ?? prop(source, "kdfParallelism"));
  // Match the legacy clients' prelogin minimums and bound untrusted work on mobile.
  if (type === 0 && iterations != null && iterations >= 5000 && iterations <= 2_000_000) {
    return { pBKDF2: { iterations } };
  }
  if (
    type === 1 &&
    iterations != null &&
    iterations >= 2 &&
    iterations <= 10 &&
    memory != null &&
    memory >= 16 &&
    memory <= 1024 &&
    parallelism != null &&
    parallelism >= 1 &&
    parallelism <= 16
  ) {
    return { argon2id: { iterations, memory, parallelism } };
  }
  return null;
}

/** The V1 or V2 account state, from AccountKeys if the server sent them, else the legacy private key. */
export function accountStateFrom(
  accountKeys: unknown,
  privateKey: unknown,
): WrappedAccountCryptographicState | null {
  const pair = prop(accountKeys, "publicKeyEncryptionKeyPair");
  const wrappedPrivateKey = str(prop(pair, "wrappedPrivateKey")) ?? str(privateKey);
  if (wrappedPrivateKey == null) {
    return null;
  }
  const signature = prop(accountKeys, "signatureKeyPair");
  const signingKey = str(prop(signature, "wrappedSigningKey"));
  const signedPublicKey = str(prop(pair, "signedPublicKey"));
  const securityState = str(prop(prop(accountKeys, "securityState"), "securityState"));
  if (signingKey != null && signedPublicKey != null && securityState != null) {
    return {
      V2: {
        private_key: wrappedPrivateKey as EncString,
        signing_key: signingKey as EncString,
        signed_public_key: signedPublicKey as SignedPublicKey,
        security_state: securityState,
      },
    };
  }
  return { V1: { private_key: wrappedPrivateKey as EncString } };
}

/**
 * Unlock material from a token response (PascalCase) or a sync response (camelCase `profile` +
 * `userDecryption`). Prefers the explicit MasterPasswordUnlock data; falls back to the legacy
 * Key with the normalised email as salt and the given KDF.
 */
export function unlockMaterialFrom(args: {
  masterPasswordUnlock: unknown;
  legacyKey: unknown;
  accountKeys: unknown;
  privateKey: unknown;
  upgradeToken?: unknown;
  email: string;
  fallbackKdf: Kdf | null;
}): UnlockMaterial | null {
  const mpu = args.masterPasswordUnlock;
  let kdf = kdfFrom(prop(mpu, "kdf"));
  let salt = str(prop(mpu, "salt"));
  let wrappedUserKey = str(prop(mpu, "masterKeyEncryptedUserKey"));
  if (kdf == null || salt == null || wrappedUserKey == null) {
    kdf = args.fallbackKdf;
    salt = normalizeEmail(args.email);
    wrappedUserKey = str(args.legacyKey);
  }
  if (kdf == null || wrappedUserKey == null) {
    return null;
  }
  const one = str(prop(args.upgradeToken, "wrappedUserKey1"));
  const two = str(prop(args.upgradeToken, "wrappedUserKey2"));
  return {
    kdf,
    salt,
    wrappedUserKey: wrappedUserKey as EncString,
    accountState: accountStateFrom(args.accountKeys, args.privateKey),
    upgradeToken:
      one != null && two != null
        ? { wrapped_user_key_1: one as EncString, wrapped_user_key_2: two as EncString }
        : null,
  };
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
