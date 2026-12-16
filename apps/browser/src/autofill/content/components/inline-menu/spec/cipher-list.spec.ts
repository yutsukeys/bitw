import { nothing } from "lit";

import { ThemeTypes } from "@bitwarden/common/platform/enums";

import { litValues } from "../../lit-stories/lit-values";
import {
  mockCipherListI18n,
  mockI18n,
  mockLoginCiphers,
  mockPasskeyCiphers,
  mockPasskeysAndPasswords,
  mockTotpCiphers,
} from "../../lit-stories/mock-data";
import { InlineMenuAction } from "../action";
import { InlineMenuCipherItem } from "../cipher-item";
import { InlineMenuCipherList } from "../cipher-list";

jest.mock("lit", () => jest.requireActual("../../lit-stories/lit-jest-mocks").litMock);
jest.mock("../container", () => ({ InlineMenuContainer: jest.fn(({ children }) => children) }));
jest.mock("../cipher-item", () => ({ InlineMenuCipherItem: jest.fn(() => "cipher-item") }));
jest.mock("../action", () => ({ InlineMenuAction: jest.fn(() => "action") }));

describe("InlineMenuCipherList", () => {
  const baseProps = {
    theme: ThemeTypes.Light,
    ...mockCipherListI18n,
    handleFillCipher: jest.fn(),
    handleViewCipher: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("showTotpUsername", () => {
    it("is true when more than one TOTP cipher is present", () => {
      InlineMenuCipherList({ ...baseProps, ciphers: mockTotpCiphers });

      expect(InlineMenuCipherItem).toHaveBeenCalledWith(
        expect.objectContaining({ showTotpUsername: true }),
      );
    });

    it("is false when only one TOTP cipher is present", () => {
      InlineMenuCipherList({ ...baseProps, ciphers: [mockTotpCiphers[0]] });

      expect(InlineMenuCipherItem).toHaveBeenCalledWith(
        expect.objectContaining({ showTotpUsername: false }),
      );
    });
  });

  it.each([
    ["passwords", mockLoginCiphers],
    ["passkeys", mockPasskeyCiphers],
    ["passkeys and passwords", mockPasskeysAndPasswords],
  ] as const)("renders only the supplied rows for %s", (_, ciphers) => {
    const values = litValues(InlineMenuCipherList({ ...baseProps, ciphers }));

    expect(values[1]).toEqual(ciphers.map(() => "cipher-item"));
    expect(jest.mocked(InlineMenuCipherItem).mock.calls.map(([props]) => props.cipher)).toEqual(
      ciphers,
    );
  });

  describe("handlers", () => {
    it("wires fill and view handlers to the matching cipher", () => {
      const cipher = mockLoginCiphers[0];
      const event = new MouseEvent("click");

      InlineMenuCipherList({ ...baseProps, ciphers: [cipher] });

      const props = (InlineMenuCipherItem as jest.Mock).mock.calls[0][0];
      props.handleFillCipher(event);
      props.handleViewCipher(event);

      expect(baseProps.handleFillCipher).toHaveBeenCalledWith(cipher, event);
      expect(baseProps.handleViewCipher).toHaveBeenCalledWith(cipher, event);
    });
  });

  describe("new item action", () => {
    const newItem = {
      actionText: mockI18n.newLogin,
      i18n: { actionAria: mockI18n.addNewLoginItemAria },
      handleAction: jest.fn(),
    };

    it("renders the new item action below the cipher list", () => {
      const values = litValues(
        InlineMenuCipherList({
          ...baseProps,
          ciphers: mockLoginCiphers,
          newItem,
        }),
      );

      expect(values[2]).toBe("action");
      expect(InlineMenuAction).toHaveBeenCalledWith(
        expect.objectContaining({
          ...newItem,
          theme: ThemeTypes.Light,
          borderedTop: true,
        }),
      );
    });

    it("omits the new item action when newItem is not provided", () => {
      const values = litValues(
        InlineMenuCipherList({
          ...baseProps,
          ciphers: mockLoginCiphers,
        }),
      );

      expect(values[2]).toBe(nothing);
      expect(InlineMenuAction).not.toHaveBeenCalled();
    });
  });
});
