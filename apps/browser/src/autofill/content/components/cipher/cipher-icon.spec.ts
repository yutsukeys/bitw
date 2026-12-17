import { nothing } from "lit";

import { ThemeTypes } from "@bitwarden/common/platform/enums";

import { litHandler, litValues } from "../lit-stories/lit-values";

import { CipherIcon } from "./cipher-icon";

jest.mock("lit", () => jest.requireActual("../lit-stories/lit-jest-mocks").litMock);
jest.mock("../icons", () => ({ Globe: () => "globe" }));

describe("CipherIcon", () => {
  const props = { color: "#6b6b70", size: "20px", theme: ThemeTypes.Light };

  it("renders only the globe when there is no image URL", () => {
    const [, image, fallback] = litValues(CipherIcon(props));
    expect(image).toBe(nothing);
    expect(fallback).toBe("globe");
  });

  it("shows a favicon only after a successful load and resets it on error", () => {
    const uri = "https://icons.example.com/example.com/icon.png";
    const [, image, fallback] = litValues(CipherIcon({ ...props, uri }));
    expect(fallback).toBe("globe");
    const values = litValues(image);
    expect(values[0]).toBe(uri);
    const img = document.createElement("img");
    img.addEventListener("load", litHandler(values, 1));
    img.addEventListener("error", litHandler(values, 2));
    img.dispatchEvent(new Event("load"));
    expect(img.classList.contains("loaded")).toBe(true);
    img.dispatchEvent(new Event("error"));
    expect(img.classList.contains("loaded")).toBe(false);
  });
});
