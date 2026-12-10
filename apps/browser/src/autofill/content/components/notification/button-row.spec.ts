import { ThemeTypes } from "@bitwarden/common/platform/enums";

import { mockI18n } from "../lit-stories/mock-data";
import { ButtonRow } from "../rows/button-row";

import { NotificationButtonRow } from "./button-row";

jest.mock("lit", () => ({
  html: jest.fn((_strings: TemplateStringsArray, ...values: any[]) => values),
}));
jest.mock("../icons", () => ({
  Business: jest.fn(),
  Family: jest.fn(),
  Folder: jest.fn(),
  User: jest.fn(),
  CollectionShared: jest.fn(),
}));
jest.mock("../rows/button-row", () => ({ ButtonRow: jest.fn() }));
jest.mock("../signals/selected-folder", () => ({
  selectedFolder: { get: jest.fn(() => "0"), set: jest.fn() },
}));
jest.mock("../signals/selected-vault", () => ({
  selectedVault: { get: jest.fn(() => "0"), set: jest.fn() },
}));
jest.mock("../signals/selected-collection", () => ({
  selectedCollection: { get: jest.fn(() => "0"), set: jest.fn() },
}));

describe("NotificationButtonRow", () => {
  const defaultProps = {
    i18n: mockI18n,
    primaryButton: {
      text: "Save",
      handlePrimaryButtonClick: jest.fn(),
    },
    personalVaultIsAllowed: true,
    theme: ThemeTypes.Light,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("folder options", () => {
    it("never offers a folder picker (the vault is one flat list)", () => {
      NotificationButtonRow(defaultProps);

      const { selectButtons } = (ButtonRow as jest.Mock).mock.calls[0][0];
      expect(selectButtons.find((b: any) => b.id === "folder")).toBeUndefined();
    });
  });

  describe("vault options", () => {
    it("does not render the vault dropdown when organizations are empty", () => {
      NotificationButtonRow({ ...defaultProps, organizations: [] });

      const { selectButtons } = (ButtonRow as jest.Mock).mock.calls[0][0];
      expect(
        selectButtons.find((dropdown: { id: string }) => dropdown.id === "organization"),
      ).toBeUndefined();
    });
  });
});
