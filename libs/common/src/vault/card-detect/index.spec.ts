import { CardView } from "../models/view/card.view";

import { detectCard } from "./index";

describe("detectCard", () => {
  it.each([
    ["414720", "Chase", "Visa"],
    ["230050", "Citi", "Mastercard"],
    ["378282", "American Express", "Amex"],
    ["400275", "Bank of America", "Visa"],
    ["400229", "Capital One", "Visa"],
    ["601111", "Discover", "Discover"],
    ["400151", "Wells Fargo", "Visa"],
    ["223323", "U.S. Bank", "Mastercard"],
    ["622202", "ICBC", "UnionPay"],
    ["621700", "China Construction Bank", "UnionPay"],
    ["621661", "Bank of China", "UnionPay"],
    ["622848", "Agricultural Bank of China", "UnionPay"],
    ["622588", "China Merchants Bank", "UnionPay"],
  ])("matches %s on both clients", (number, issuer, brand) => {
    expect(detectCard(number)).toEqual({ issuer, brand });
    expect(detectCard(number, CardView.getCardBrandByPatterns)).toEqual({ issuer, brand });
  });

  it.each(["4", "34", "37", "6011", "65", "36", "300", "305", "3528", "3589", "5555555555554444"])(
    "matches CardView for %s",
    (number) => {
      expect(detectCard(number).brand).toBe(CardView.getCardBrandByPatterns(number));
    },
  );

  it.each(["51", "55", "2221", "2720", "5555-5555 5555 4444"])(
    "recognizes Mastercard while typing %s",
    (number) => {
      expect(detectCard(number, CardView.getCardBrandByPatterns).brand).toBe("Mastercard");
      expect(detectCard(number).brand).toBe("Mastercard");
    },
  );

  it("uses only an exact six-digit BIN, ignoring spaces and hyphens", () => {
    expect(detectCard("4147 2")).toEqual({ brand: "Visa" });
    expect(detectCard(" 4147-20 00 ")).toEqual({ brand: "Visa", issuer: "Chase" });
    expect(detectCard("424242")).toEqual({ brand: "Visa" });
  });

  it.each([null, undefined, "", "  ", "41x4720", "2220", "2721", "50", "56", "999999"])(
    "makes no suggestion for %s",
    (number) => {
      expect(detectCard(number)).toEqual({});
    },
  );
});
