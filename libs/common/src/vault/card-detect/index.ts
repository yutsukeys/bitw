import { issuerData } from "./issuer.data";

type Issuer = { name: string; unionPay: boolean };

// Decode once, on the first six-digit lookup. Each bank's base-36 entries are
// gaps from the previous end, optionally followed by a run of additional BINs.
function readIssuers(): Map<number, Issuer> {
  const issuers = new Map<number, Issuer>();
  for (const line of issuerData.split("\n").slice(1)) {
    const [name, flag, ranges] = line.split("|");
    const issuer = { name, unionPay: flag === "1" };
    let bin = 0;
    for (const range of ranges.split(" ")) {
      const [gap, run = "0"] = range.split(".");
      bin += parseInt(gap, 36);
      const end = bin + parseInt(run, 36);
      for (let i = bin; i <= end; i++) {
        issuers.set(i, issuer);
      }
      bin = end;
    }
  }
  return issuers;
}

let issuers: Map<number, Issuer> | undefined;

// The PWA can't import the decorated CardView and its application dependencies.
// Keep its prefix rules aligned with getCardBrandByPatterns (see parity tests).
function matchPrefix(digits: string): string | undefined {
  if (/^4/.test(digits)) {
    return "Visa";
  }
  if (/^3[47]/.test(digits)) {
    return "Amex";
  }
  if (/^(6011|65|622(12[6-9]|1[3-9]\d|[2-8]\d\d|9[01]\d|92[0-5]))/.test(digits)) {
    return "Discover";
  }
  if (/^3(6|0[0-5])/.test(digits)) {
    return "Diners Club";
  }
  if (/^35(2[89]|[3-8]\d)/.test(digits)) {
    return "JCB";
  }
  return undefined;
}

function earlyBrand(digits: string): string | undefined {
  // CardView only matches Mastercard once all 16 digits are present.
  const prefix = Number(digits.slice(0, 4));
  if (/^5[1-5]/.test(digits) || (prefix >= 2221 && prefix <= 2720)) {
    return "Mastercard";
  }
  if (/^64[4-9]/.test(digits)) {
    return "Discover";
  }
  if (/^62/.test(digits)) {
    return "UnionPay";
  }
  return undefined;
}

/** Suggestions only. Keep the stored number, including any formatting, untouched. */
export function detectCard(
  number: string | null | undefined,
  match: (digits: string) => string | undefined = matchPrefix,
): { brand?: string; issuer?: string } {
  const digits = number?.replace(/[\s-]/g, "");
  if (!digits || /\D/.test(digits)) {
    return {};
  }
  const bank =
    digits.length >= 6 ? (issuers ??= readIssuers()).get(Number(digits.slice(0, 6))) : undefined;
  // Some UnionPay cards also route through Discover. Prefer the exact BIN.
  return {
    brand: bank?.unionPay ? "UnionPay" : (match(digits) ?? earlyBrand(digits)),
    issuer: bank?.name,
  };
}
