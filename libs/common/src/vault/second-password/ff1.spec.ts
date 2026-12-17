import { ff1 } from "./ff1";

// https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/FF1samples.pdf
describe("NIST FF1 AES-256 radix 10", () => {
  let key: CryptoKey;

  beforeAll(async () => {
    const bytes = Buffer.from(
      "2b7e151628aed2a6abf7158809cf4f3cef4359d8d580aa4f7f036d6f04fc6a94",
      "hex",
    );
    key = await globalThis.crypto.subtle.importKey("raw", bytes, "AES-CBC", false, ["encrypt"]);
  });

  it.each([
    { sample: 7, tweak: "", ciphertext: "6657667009" },
    { sample: 8, tweak: "9876543210", ciphertext: "1001623463" },
  ])("encrypts and decrypts sample #$sample", async ({ tweak, ciphertext }) => {
    const bytes = new TextEncoder().encode(tweak);
    expect(await ff1(key, "0123456789", bytes, "encrypt")).toBe(ciphertext);
    expect(await ff1(key, ciphertext, bytes, "decrypt")).toBe("0123456789");
  });
});
