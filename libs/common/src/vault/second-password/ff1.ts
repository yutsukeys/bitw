const BLOCK_BYTES = 16;
const ZERO_IV = new Uint8Array(BLOCK_BYTES);

// WebCrypto adds a padding block. With a zero IV the first block is exactly AES(input).
async function aesBlock(key: CryptoKey, input: Uint8Array<ArrayBuffer>) {
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-CBC", iv: ZERO_IV },
    key,
    input,
  );
  return new Uint8Array(encrypted, 0, BLOCK_BYTES);
}

/**
 * NIST SP 800-38G, algorithms 7 and 8, restricted to decimal card fields and the
 * ten-digit NIST samples. The two-digit minimum follows the 2016 specification.
 */
export async function ff1(
  key: CryptoKey,
  digits: string,
  tweak: Uint8Array,
  direction: "encrypt" | "decrypt",
): Promise<string> {
  if (!/^\d{2,10}$/.test(digits)) {
    throw new Error("FF1 requires 2 to 10 decimal digits");
  }

  const n = digits.length;
  const u = Math.floor(n / 2);
  const v = n - u;
  // The longer half has at most five digits. Its unsigned value fits in b bytes,
  // so d = 4 * ceil(b / 4) + 4 is always 8 and S needs only the first half of R.
  const b = v <= 2 ? 1 : v <= 4 ? 2 : 3;
  const p = new Uint8Array([1, 2, 1, 0, 0, 10, 10, u, 0, 0, 0, n, 0, 0, 0, 0]);
  new DataView(p.buffer).setUint32(12, tweak.length);
  const q = new Uint8Array(Math.ceil((tweak.length + 1 + b) / BLOCK_BYTES) * BLOCK_BYTES);
  q.set(tweak);

  // FF1's PRF chains AES over P || Q. Only the last block varies between rounds.
  let chain = await aesBlock(key, p);
  const last = q.length - BLOCK_BYTES;
  for (let offset = 0; offset < last; offset += BLOCK_BYTES) {
    for (let j = 0; j < BLOCK_BYTES; j++) {
      chain[j] ^= q[offset + j];
    }
    chain = await aesBlock(key, chain);
  }

  const decrypt = direction === "decrypt";
  let left = Number(digits.slice(0, u));
  let right = Number(digits.slice(u));
  for (let step = 0; step < 10; step++) {
    const round = decrypt ? 9 - step : step;
    const m = round % 2 === 0 ? u : v;
    const modulus = 10 ** m;
    q[q.length - b - 1] = round;
    let value = decrypt ? left : right;
    for (let j = 1; j <= b; j++) {
      q[q.length - j] = value & 0xff;
      value >>>= 8;
    }
    const block = q.slice(last);
    for (let j = 0; j < BLOCK_BYTES; j++) {
      block[j] ^= chain[j];
    }
    const r = await aesBlock(key, block);
    // Reduce before converting to Number so the low bits of the 64-bit value survive.
    const y = Number(new DataView(r.buffer).getBigUint64(0) % BigInt(modulus));
    const next = (decrypt ? right - y + modulus : left + y) % modulus;
    [left, right] = decrypt ? [next, left] : [right, next];
  }
  return String(left).padStart(u, "0") + String(right).padStart(v, "0");
}
