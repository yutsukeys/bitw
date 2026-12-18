import { PureCrypto, PublicKeyEncryptionAlgorithm } from "@bitwarden/sdk-internal";

// Exercise the same public entry point as the PWA, in an isolated test bundle.
// eslint-disable-next-line no-restricted-imports
import { createVaultCore } from "../../src/core";
// eslint-disable-next-line no-restricted-imports
import { CardKeyMemory } from "../../src/core/card-key-memory";
// eslint-disable-next-line no-restricted-imports
import {
  buildCard,
  cardFingerprint,
  checkAfterSync,
  checkAfterWrite,
  storedSecrets,
} from "../../src/core/card-lock";
// eslint-disable-next-line no-restricted-imports
import { detailFrom, summaryFrom } from "../../src/core/mapping";

declare global {
  interface Window {
    core: ReturnType<typeof createVaultCore>;
    CardKeyMemory: typeof CardKeyMemory;
    fixture: typeof fixture;
    summaryFrom: typeof summaryFrom;
    detailFrom: typeof detailFrom;
    buildCard: typeof buildCard;
    storedSecrets: typeof storedSecrets;
    cardFingerprint: typeof cardFingerprint;
    checkAfterSync: typeof checkAfterSync;
    checkAfterWrite: typeof checkAfterWrite;
  }
}

/** Ephemeral V1 credentials for exercising challenges without contacting an identity service. */
function fixture(email: string, password: string) {
  const userKey = PureCrypto.make_user_key_aes256_cbc_hmac();
  const privateKey = PureCrypto.make_public_key_encryption_private_key(
    PublicKeyEncryptionAlgorithm.RsaOaepSha1,
  );
  try {
    return {
      Key: PureCrypto.encrypt_user_key_with_master_password(userKey, password, email, {
        pBKDF2: { iterations: 600000 },
      }),
      PrivateKey: PureCrypto.symmetric_encrypt_bytes(privateKey, userKey),
    };
  } finally {
    privateKey.fill(0);
    userKey.fill(0);
  }
}

window.core = createVaultCore();
window.CardKeyMemory = CardKeyMemory;
window.fixture = fixture;
window.summaryFrom = summaryFrom;
window.detailFrom = detailFrom;
window.buildCard = buildCard;
window.storedSecrets = storedSecrets;
window.cardFingerprint = cardFingerprint;
window.checkAfterSync = checkAfterSync;
window.checkAfterWrite = checkAfterWrite;
