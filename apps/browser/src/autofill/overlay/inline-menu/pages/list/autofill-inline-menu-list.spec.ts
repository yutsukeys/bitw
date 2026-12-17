import { mock } from "jest-mock-extended";
import { nothing, render } from "lit";

import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { CipherType } from "@bitwarden/common/vault/enums";

import { BrowserApi } from "../../../../../platform/browser/browser-api";
import { InlineMenuCipherData } from "../../../../background/abstractions/overlay.background";
import { ActionButton } from "../../../../content/components/buttons/action-button";
import {
  InlineMenuCipherList,
  InlineMenuPasswordGenerator,
  InlineMenuPrompt,
} from "../../../../content/components/inline-menu";
import {
  createAutofillOverlayCipherDataMock,
  createInitAutofillInlineMenuListMessageMock,
  overlayPagesTranslations,
} from "../../../../spec/autofill-mocks";
import { flushPromises, postWindowMessage } from "../../../../spec/testing-utils";
import { EventSecurity } from "../../../../utils/event-security";

import { AutofillInlineMenuList } from "./autofill-inline-menu-list";

jest.mock("lit", () => ({ render: jest.fn(), nothing: Symbol("nothing") }));
jest.mock("@emotion/css", () => ({ css: jest.fn(() => "") }));
jest.mock("../../../../content/components/inline-menu", () => ({
  InlineMenuContainer: jest.fn(({ children }) => children),
  InlineMenuPrompt: jest.fn(() => "prompt"),
  InlineMenuCipherList: jest.fn(() => "cipher-list"),
  InlineMenuPasswordGenerator: jest.fn(() => "password-generator"),
}));
jest.mock("../../../../content/components/buttons/action-button", () => ({
  ActionButton: jest.fn(() => "action-button"),
}));
jest.mock("../../../../content/components/icons", () => ({
  Lock: jest.fn(),
  Plus: jest.fn(),
  ExternalLink: jest.fn(),
  Key: jest.fn(),
  Refresh: jest.fn(),
}));

describe("AutofillInlineMenuList", () => {
  const generatedPassword = "generatedPassword!1";
  globalThis.customElements.define("autofill-inline-menu-list", AutofillInlineMenuList);
  global.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));

  let autofillInlineMenuList: AutofillInlineMenuList | null;
  const portKey: string = "inlineMenuListPortKey";
  const expectedOrigin = BrowserApi.getRuntimeURL("")?.slice(0, -1) || "chrome-extension://id";
  const events: { eventName: any; callback: any }[] = [];

  beforeEach(() => {
    jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(true);
    const oldEv = globalThis.addEventListener;
    globalThis.addEventListener = (eventName: any, callback: any) => {
      events.push({ eventName, callback });
      oldEv.call(globalThis, eventName, callback);
    };
    document.body.innerHTML = `<autofill-inline-menu-list></autofill-inline-menu-list>`;
    autofillInlineMenuList = document.querySelector("autofill-inline-menu-list");
    jest.spyOn(globalThis.document, "createElement");
    jest.spyOn(globalThis.parent, "postMessage");
  });

  afterEach(() => {
    jest.clearAllMocks();
    events.forEach(({ eventName, callback }) => {
      globalThis.removeEventListener(eventName, callback);
    });
  });

  describe("initAutofillInlineMenuList", () => {
    it("adds the no-animations class to the container when showAnimations is false", async () => {
      postWindowMessage(
        createInitAutofillInlineMenuListMessageMock({
          authStatus: AuthenticationStatus.Unlocked,
          ciphers: [],
          portKey,
          showAnimations: false,
        }),
      );
      await flushPromises();

      const container = autofillInlineMenuList["inlineMenuListContainer"];
      expect(container.classList.contains("no-animations")).toBe(true);
    });

    it.each([true, false])(
      "labels unnamed rows before rendering (Lit %s)",
      async (useLitComponents) => {
        const login = { passkey: { rpName: "", userName: "" } };
        const unnamed = createAutofillOverlayCipherDataMock(1, { name: "", login });
        const ciphers = [
          {
            ...unnamed,
            icon: { ...unnamed.icon, image: "https://icons.example/gate.com/icon.png" },
          },
          { ...unnamed, id: "2", name: "  " },
          { ...unnamed, id: "3", login: { passkey: null } },
        ];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            ciphers,
            useLitComponents,
            portKey,
            translations: { ...overlayPagesTranslations, typePasskey: "Passkey" },
          }),
        );
        await flushPromises();
        const names = useLitComponents
          ? jest
              .mocked(InlineMenuCipherList)
              .mock.calls.slice(-1)[0][0]
              .ciphers.map(({ name }) => name)
          : [...autofillInlineMenuList["ciphersList"].querySelectorAll(".cipher-name")].map(
              (node) => node.textContent,
            );
        expect(names).toEqual(["gate.com", "Passkey", "Login"]);
      },
    );

    it("stores useLitComponents from the init message when enabled", async () => {
      postWindowMessage(
        createInitAutofillInlineMenuListMessageMock({
          authStatus: AuthenticationStatus.Unlocked,
          ciphers: [],
          portKey,
          useLitComponents: true,
        }),
      );
      await flushPromises();

      expect(autofillInlineMenuList["useLitComponents"]).toBe(true);
    });

    it("defaults useLitComponents to false when omitted from the init message", async () => {
      postWindowMessage(
        createInitAutofillInlineMenuListMessageMock({
          authStatus: AuthenticationStatus.Unlocked,
          ciphers: [],
          portKey,
        }),
      );
      await flushPromises();

      expect(autofillInlineMenuList["useLitComponents"]).toBe(false);
    });

    describe("Lit prompt rendering when useLitComponents is enabled", () => {
      it("renders the Lit locked prompt", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
            ciphers: [],
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuPrompt).toHaveBeenCalledWith(
          expect.objectContaining({
            dataTestId: "inline-menu-locked-state",
            actionDataTestId: "inline-menu-unlock-button",
          }),
        );
        const [, promptHost] = jest.mocked(render).mock.calls[0];
        expect(promptHost).toBe(
          autofillInlineMenuList["inlineMenuListContainer"].firstElementChild,
        );
      });

      it("allows the user to unlock the vault from the Lit locked prompt", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
            ciphers: [],
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleAction } = (InlineMenuPrompt as jest.Mock).mock.calls[0][0];
        handleAction(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "unlockVault", portKey, token: "test-token" },
          expectedOrigin,
        );
      });

      it("renders the Lit empty-state prompt", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuPrompt).toHaveBeenCalledWith(
          expect.objectContaining({
            dataTestId: "inline-menu-empty-state",
            actionDataTestId: "inline-menu-new-item-button",
          }),
        );
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(".no-items"),
        ).toBeNull();
      });

      it("renders the Lit show all items action with the new item action when the empty list is filtered", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            inlineMenuFilterIsActive: true,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuPrompt).toHaveBeenCalledWith(
          expect.objectContaining({
            actionDataTestId: "inline-menu-new-item-button",
            handleKeyUp: expect.any(Function),
            secondaryAction: expect.objectContaining({
              actionDataTestId: "inline-menu-show-all-items-button",
              handleKeyUp: expect.any(Function),
            }),
          }),
        );
      });

      it("renders the Lit show all items action below a filtered cipher list", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [createAutofillOverlayCipherDataMock(1)],
            inlineMenuFilterIsActive: true,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuCipherList).toHaveBeenCalledWith(
          expect.objectContaining({
            onListEdgeReached: expect.any(Function),
            newItem: expect.objectContaining({
              actionDataTestId: "inline-menu-show-all-items-button",
              handleKeyUp: expect.any(Function),
            }),
          }),
        );
      });

      it("allows the user to add a vault item from the Lit empty-state prompt", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleAction } = (InlineMenuPrompt as jest.Mock).mock.calls[0][0];
        handleAction(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "addNewVaultItem",
            portKey,
            addNewCipherType: CipherType.Login,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("keeps the legacy empty-state DOM when useLitComponents is false", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            portKey,
            useLitComponents: false,
          }),
        );
        await flushPromises();

        expect(InlineMenuPrompt).not.toHaveBeenCalled();
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(".no-items"),
        ).not.toBeNull();
      });

      it("renders the Lit save-login prompt", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            portKey,
            useLitComponents: true,
            showSaveLoginMenu: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuPrompt).toHaveBeenCalledWith(
          expect.objectContaining({
            dataTestId: "inline-menu-save-login",
            actionDataTestId: "inline-menu-save-login-button",
            handleKeyUp: expect.any(Function),
          }),
        );
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(".save-login"),
        ).toBeNull();
      });

      it("refocuses the Lit save-login button on ArrowDown", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            portKey,
            useLitComponents: true,
            showSaveLoginMenu: true,
          }),
        );
        await flushPromises();

        const { handleKeyUp } = (InlineMenuPrompt as jest.Mock).mock.calls[0][0];
        const target = document.createElement("button");
        const focusSpy = jest.spyOn(target, "focus");
        const event = new KeyboardEvent("keyup", { code: "ArrowDown" });
        Object.defineProperty(event, "target", { value: target });

        handleKeyUp(event);

        expect(focusSpy).toHaveBeenCalled();
      });

      it("keeps the legacy locked DOM when useLitComponents is false", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
            ciphers: [],
            portKey,
            useLitComponents: false,
          }),
        );
        await flushPromises();

        expect(InlineMenuPrompt).not.toHaveBeenCalled();
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#unlock-button"),
        ).not.toBeNull();
      });
    });

    describe("Lit cipher list rendering when useLitComponents is enabled", () => {
      it("renders the Lit cipher list instead of the legacy list DOM", async () => {
        const ciphers = [createAutofillOverlayCipherDataMock(1)];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuCipherList).toHaveBeenCalledWith(
          expect.objectContaining({
            ciphers,
            handleFillCipher: expect.any(Function),
            handleViewCipher: expect.any(Function),
            onTotpPeriodElapsed: expect.any(Function),
          }),
        );
        const [, listHost] = jest.mocked(render).mock.calls[0];
        expect(listHost).toBe(autofillInlineMenuList["inlineMenuListContainer"].firstElementChild);
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".inline-menu-list-actions",
          ),
        ).toBeNull();
      });

      it("renders the Lit new item action when account creation is enabled", async () => {
        const ciphers = [createAutofillOverlayCipherDataMock(1)];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
            showInlineMenuAccountCreation: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuCipherList).toHaveBeenCalledWith(
          expect.objectContaining({
            newItem: expect.objectContaining({
              actionDataTestId: "inline-menu-new-item-button",
            }),
          }),
        );
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#new-item-button"),
        ).toBeNull();
      });

      it("adds a vault item from the Lit cipher list new item action", async () => {
        const ciphers = [createAutofillOverlayCipherDataMock(1)];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
            showInlineMenuAccountCreation: true,
          }),
        );
        await flushPromises();

        const { newItem } = (InlineMenuCipherList as jest.Mock).mock.calls[0][0];
        newItem.handleAction(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "addNewVaultItem",
            portKey,
            addNewCipherType: CipherType.Login,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("fills a cipher from the Lit cipher list", async () => {
        const ciphers = [createAutofillOverlayCipherDataMock(1)];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleFillCipher } = (InlineMenuCipherList as jest.Mock).mock.calls[0][0];
        handleFillCipher(ciphers[0], new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: "1",
            usePasskey: false,
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("renders the Lit action button loader when a passkey cipher is filled", async () => {
        const ciphers = [
          createAutofillOverlayCipherDataMock(1, {
            login: {
              username: "username1",
              passkey: {
                rpName: "https://example.com",
                userName: "username1",
              },
            },
          }),
        ];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleFillCipher } = (InlineMenuCipherList as jest.Mock).mock.calls[0][0];
        handleFillCipher(ciphers[0], new Event("click"));

        expect(ActionButton).toHaveBeenCalledWith(
          expect.objectContaining({
            isLoading: true,
          }),
        );
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".passkey-authenticating-loader",
          ),
        ).toBeNull();
      });

      it("views a cipher from the Lit cipher list", async () => {
        const ciphers = [createAutofillOverlayCipherDataMock(1)];
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleViewCipher } = (InlineMenuCipherList as jest.Mock).mock.calls[0][0];
        handleViewCipher(ciphers[0], new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "viewSelectedCipher",
            inlineMenuCipherId: "1",
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("refreshes overlay ciphers when a Lit TOTP period elapses", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [createAutofillOverlayCipherDataMock(1)],
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { onTotpPeriodElapsed } = (InlineMenuCipherList as jest.Mock).mock.calls[0][0];
        onTotpPeriodElapsed();

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "refreshOverlayCiphers", portKey, token: "test-token" },
          expectedOrigin,
        );
      });

      it("does not duplicate cipher lists on updates when Lit is enabled", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [createAutofillOverlayCipherDataMock(1)],
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();
        const [, initialHost] = jest.mocked(render).mock.calls[0];
        jest.mocked(InlineMenuCipherList).mockClear();
        jest.mocked(render).mockClear();

        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [createAutofillOverlayCipherDataMock(2)],
          token: "test-token",
        });
        await flushPromises();

        expect(InlineMenuCipherList).toHaveBeenCalledTimes(1);
        expect(render).toHaveBeenCalledTimes(2);
        expect(render).toHaveBeenNthCalledWith(1, nothing, initialHost);
        expect(render).toHaveBeenNthCalledWith(2, "cipher-list", initialHost);
        expect(autofillInlineMenuList["inlineMenuListContainer"].firstElementChild).toBe(
          initialHost,
        );
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll("ul").length,
        ).toBe(0);
      });

      it("renders only the first page of Lit ciphers", async () => {
        const ciphers = Array.from({ length: 8 }, (_, index) =>
          createAutofillOverlayCipherDataMock(index + 1),
        );
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuCipherList).toHaveBeenCalledWith(
          expect.objectContaining({
            ciphers: ciphers.slice(0, 6),
          }),
        );
        expect(autofillInlineMenuList["currentCipherIndex"]).toBe(6);
      });

      it("loads more Lit ciphers when the user scrolls near the bottom", async () => {
        jest.useFakeTimers();
        const ciphers = Array.from({ length: 8 }, (_, index) =>
          createAutofillOverlayCipherDataMock(index + 1),
        );
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const scrollEl = document.createElement("div");
        scrollEl.setAttribute("data-cipher-list-scroll", "");
        Object.defineProperty(scrollEl, "offsetHeight", { value: 100 });
        Object.defineProperty(scrollEl, "scrollHeight", { value: 500 });
        scrollEl.scrollTop = 400;
        autofillInlineMenuList["litHost"].appendChild(scrollEl);
        autofillInlineMenuList["setupLitCipherListScrollListeners"]();
        jest.mocked(InlineMenuCipherList).mockClear();

        scrollEl.dispatchEvent(new Event("scroll"));
        jest.runAllTimers();

        expect(InlineMenuCipherList).toHaveBeenCalledWith(
          expect.objectContaining({
            ciphers,
          }),
        );
        expect(autofillInlineMenuList["currentCipherIndex"]).toBe(8);
        jest.useRealTimers();
      });

      it("debounces the Lit cipher list scroll handler", async () => {
        jest.useFakeTimers();
        const ciphers = Array.from({ length: 8 }, (_, index) =>
          createAutofillOverlayCipherDataMock(index + 1),
        );
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const scrollEl = document.createElement("div");
        scrollEl.setAttribute("data-cipher-list-scroll", "");
        Object.defineProperty(scrollEl, "offsetHeight", { value: 100 });
        Object.defineProperty(scrollEl, "scrollHeight", { value: 500 });
        scrollEl.scrollTop = 400;
        autofillInlineMenuList["litHost"].appendChild(scrollEl);
        autofillInlineMenuList["setupLitCipherListScrollListeners"]();
        autofillInlineMenuList["cipherListScrollDebounceTimeout"] = setTimeout(jest.fn, 0);
        const handleDebouncedLitScrollEventSpy = jest.spyOn(
          autofillInlineMenuList as any,
          "handleDebouncedLitScrollEvent",
        );

        scrollEl.dispatchEvent(new Event("scroll"));
        jest.advanceTimersByTime(100);
        scrollEl.dispatchEvent(new Event("scroll"));
        jest.advanceTimersByTime(100);
        scrollEl.dispatchEvent(new Event("scroll"));
        jest.advanceTimersByTime(400);

        expect(handleDebouncedLitScrollEventSpy).toHaveBeenCalledTimes(1);
        jest.useRealTimers();
      });

      it("keeps the legacy cipher list DOM when useLitComponents is false", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [createAutofillOverlayCipherDataMock(1)],
            portKey,
            useLitComponents: false,
          }),
        );
        await flushPromises();

        expect(InlineMenuCipherList).not.toHaveBeenCalled();
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".inline-menu-list-actions",
          ),
        ).not.toBeNull();
      });
    });

    describe("Lit password generator rendering when useLitComponents is enabled", () => {
      it("renders the Lit password generator instead of the legacy DOM", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            generatedPassword,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        expect(InlineMenuPasswordGenerator).toHaveBeenCalledWith(
          expect.objectContaining({
            password: generatedPassword,
            handleFillPassword: expect.any(Function),
            handleRefreshPassword: expect.any(Function),
          }),
        );
        const [, listHost] = jest.mocked(render).mock.calls[0];
        expect(listHost).toBe(autofillInlineMenuList["inlineMenuListContainer"].firstElementChild);
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".password-generator-container",
          ),
        ).toBeNull();
      });

      it("fills the generated password from the Lit password generator", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            generatedPassword,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleFillPassword } = (InlineMenuPasswordGenerator as jest.Mock).mock.calls[0][0];
        handleFillPassword(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "fillGeneratedPassword", portKey, token: "test-token" },
          expectedOrigin,
        );
      });

      it("refreshes the generated password from the Lit password generator", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            generatedPassword,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();

        const { handleRefreshPassword } = (InlineMenuPasswordGenerator as jest.Mock).mock
          .calls[0][0];
        handleRefreshPassword(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "refreshGeneratedPassword", portKey, token: "test-token" },
          expectedOrigin,
        );
      });

      it("re-renders the Lit password generator when the password is updated", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            generatedPassword,
            portKey,
            useLitComponents: true,
          }),
        );
        await flushPromises();
        jest.mocked(InlineMenuPasswordGenerator).mockClear();
        jest.mocked(render).mockClear();

        const updatedPassword = "updatedPassword!2";
        postWindowMessage({
          command: "updateAutofillInlineMenuGeneratedPassword",
          generatedPassword: updatedPassword,
          token: "test-token",
        });
        await flushPromises();

        expect(InlineMenuPasswordGenerator).toHaveBeenCalledWith(
          expect.objectContaining({ password: updatedPassword }),
        );
        expect(render).toHaveBeenCalledWith("password-generator", expect.any(HTMLElement));
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".password-generator-container",
          ),
        ).toBeNull();
      });

      it("keeps the legacy password generator DOM when useLitComponents is false", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            generatedPassword,
            portKey,
            useLitComponents: false,
          }),
        );
        await flushPromises();

        expect(InlineMenuPasswordGenerator).not.toHaveBeenCalled();
        expect(autofillInlineMenuList["passwordGeneratorContainer"]).not.toBeNull();
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".password-generator-container",
          ),
        ).not.toBeNull();
      });
    });

    describe("the locked inline menu for an unauthenticated user", () => {
      beforeEach(() => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
            cipherList: [],
            portKey,
          }),
        );
      });

      it("creates the views for the locked inline menu", () => {
        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      describe("unlocking with the master password in the list", () => {
        const input = () =>
          autofillInlineMenuList["inlineMenuListContainer"].querySelector<HTMLInputElement>(
            ".inline-menu-master-password-input",
          );
        const error = () =>
          autofillInlineMenuList["inlineMenuListContainer"].querySelector<HTMLElement>(
            ".inline-menu-master-password-error",
          );
        const submit = () => {
          input().dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", bubbles: true }));
        };

        it("sends the typed master password to the background and clears the field", () => {
          input().value = "correct horse";
          submit();

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            {
              command: "unlockVaultWithMasterPassword",
              masterPassword: "correct horse",
              portKey,
              token: "test-token",
            },
            expectedOrigin,
          );
          expect(input().value).toBe("");
        });

        it("sends nothing for an empty field", () => {
          (globalThis.parent.postMessage as jest.Mock).mockClear();
          submit();

          expect(globalThis.parent.postMessage).not.toHaveBeenCalledWith(
            expect.objectContaining({ command: "unlockVaultWithMasterPassword" }),
            expectedOrigin,
          );
        });

        it("says so when the background does not accept the password, and lets the user retry", () => {
          input().value = "wrong";
          submit();
          expect(error().hidden).toBe(true);

          postWindowMessage({ command: "inlineMenuMasterPasswordRejected", token: "test-token" });

          expect(error().hidden).toBe(false);
          expect(error().textContent).toBe("invalidMasterPassword");

          input().value = "right";
          submit();
          expect(globalThis.parent.postMessage).toHaveBeenLastCalledWith(
            expect.objectContaining({ masterPassword: "right" }),
            expectedOrigin,
          );
        });
      });

      it("allows the user to unlock the vault", () => {
        const unlockButton =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#unlock-button");

        unlockButton.dispatchEvent(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "unlockVault", portKey, token: "test-token" },
          expectedOrigin,
        );
      });
    });

    describe("a passkey registration", () => {
      const registration = {
        credentialName: "Example",
        userName: "me",
        logins: [{ inlineMenuCipherId: "passkey-login-0", name: "Login a", username: "user-a" }],
      };
      const buttons = () => [
        ...autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll<HTMLButtonElement>(
          ".inline-menu-passkey-registration button",
        ),
      ];

      beforeEach(async () => {
        const now = jest.spyOn(globalThis.performance, "now").mockReturnValue(0);
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            portKey,
            passkeyRegistration: registration,
          }),
        );
        await flushPromises();
        // Past the guard that ignores the second click of a double click.
        now.mockReturnValue(1000);
      });

      afterEach(() => {
        jest.restoreAllMocks();
      });

      it("asks where to save the passkey instead of listing logins", () => {
        const container = autofillInlineMenuList["inlineMenuListContainer"];

        expect(container.querySelector(".inline-menu-fill-confirm-title").textContent).toBe(
          "savePasskey",
        );
        expect(container.querySelector(".inline-menu-fill-confirm-subtitle").textContent).toBe(
          "Example · me",
        );
        expect(buttons().map((b) => b.textContent)).toEqual([
          "savePasskeyNewLogin",
          "Login a · user-a",
          "cancel",
        ]);
      });

      it.each([0, 1])("sends only the first save from button %i", (index) => {
        const choices = buttons();
        choices[index].click();
        choices[index].click();
        choices[1 - index].click();
        const saves = (globalThis.parent.postMessage as jest.Mock).mock.calls.filter(
          ([message]) => message.command === "saveInlineMenuPasskey",
        );
        expect(saves).toHaveLength(1);
      });

      it("keeps all four saved logins and Cancel in a scrollable panel within the frame", () => {
        autofillInlineMenuList["resetInlineMenuContainer"]();
        autofillInlineMenuList["buildPasskeyRegistrationPanel"]({
          ...registration,
          logins: Array(4).fill(registration.logins[0]),
        });
        const panel = buttons()[0].closest<HTMLElement>(".inline-menu-passkey-registration");
        expect(buttons()).toHaveLength(6);
        expect(panel.style.overflowY).toBe("auto");
        expect(panel.style.maxHeight).toBe("222px");
        postWindowMessage({
          command: "updateAutofillInlineMenuListMaxHeight",
          maxHeight: 150,
          token: "test-token",
        });
        expect(panel.style.maxHeight).toBe("150px");
        postWindowMessage({
          command: "updateAutofillInlineMenuListMaxHeight",
          maxHeight: 0,
          token: "test-token",
        });
        expect(panel.style.maxHeight).toBe("222px");
      });

      it("saves to a new login", () => {
        const [asNew] = buttons();

        asNew.dispatchEvent(new Event("click"));
        expect(globalThis.parent.postMessage).toHaveBeenLastCalledWith(
          {
            command: "saveInlineMenuPasskey",
            inlineMenuCipherId: undefined,
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("saves to a chosen login", () => {
        const [, toLogin] = buttons();
        toLogin.dispatchEvent(new Event("click"));
        expect(globalThis.parent.postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({
            command: "saveInlineMenuPasskey",
            inlineMenuCipherId: "passkey-login-0",
          }),
          expectedOrigin,
        );
      });

      it("cancels registration", () => {
        const [, , cancel] = buttons();
        cancel.dispatchEvent(new Event("click"));
        expect(globalThis.parent.postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({ command: "cancelInlineMenuPasskeyRegistration" }),
          expectedOrigin,
        );
      });

      it("is not replaced by a refresh of the logins", () => {
        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [createAutofillOverlayCipherDataMock(2)],
          token: "test-token",
        });

        expect(buttons()).toHaveLength(3);
      });
    });

    describe("choosing a saved login for a new passkey", () => {
      let now: jest.SpyInstance;
      const init = async (login: Record<string, unknown>) => {
        now = jest.spyOn(globalThis.performance, "now").mockReturnValue(0);
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            portKey,
            passkeyRegistration: {
              credentialName: "Example",
              userName: "me",
              logins: [
                {
                  inlineMenuCipherId: "passkey-login-0",
                  name: "Login a",
                  username: "user-a",
                  ...login,
                },
              ],
            },
          }),
        );
        await flushPromises();
        now.mockReturnValue(1000);
      };
      const container = () => autofillInlineMenuList["inlineMenuListContainer"];
      const click = (selector: string) =>
        container().querySelector(selector).dispatchEvent(new Event("click"));
      const title = () => container().querySelector(".inline-menu-fill-confirm-title").textContent;
      const saves = () =>
        (globalThis.parent.postMessage as jest.Mock).mock.calls
          .map(([message]) => message)
          .filter((message) => message.command === "saveInlineMenuPasskey");

      afterEach(() => {
        jest.restoreAllMocks();
      });

      it("labels an unnamed save destination with the site", async () => {
        await init({ name: "", username: "" });
        expect(
          container().querySelector(".inline-menu-fill-confirm-button--secondary").textContent,
        ).toBe("Example");
      });

      it("asks before replacing a passkey the login already holds", async () => {
        await init({ hasPasskey: true });

        click(".inline-menu-fill-confirm-button--secondary");
        expect(title()).toBe("overwritePasskey");
        expect(saves()).toEqual([]);

        now.mockReturnValue(2000);
        click(".inline-menu-fill-confirm-button--primary");
        click(".inline-menu-fill-confirm-button--primary");
        expect(saves()).toEqual([
          expect.objectContaining({ inlineMenuCipherId: "passkey-login-0" }),
        ]);
      });

      it("goes back to the choice from the overwrite question", async () => {
        await init({ hasPasskey: true });
        click(".inline-menu-fill-confirm-button--secondary");

        now.mockReturnValue(2000);
        click(".inline-menu-fill-confirm-button--text");

        expect(title()).toBe("savePasskey");
        expect(saves()).toEqual([]);
      });

      it("keeps the save choice fixed during verification and permits retry after rejection", async () => {
        await init({ masterPasswordRequired: true });
        click(".inline-menu-fill-confirm-button--secondary");
        const input = container().querySelector<HTMLInputElement>(
          ".inline-menu-master-password-input",
        );
        input.value = "attempt";
        click(".inline-menu-fill-confirm-button--primary");
        click(".inline-menu-fill-confirm-button--text");
        expect(title()).toBe("Login a · user-a");
        postWindowMessage({ command: "inlineMenuMasterPasswordRejected", token: "test-token" });
        input.value = "retry";
        click(".inline-menu-fill-confirm-button--primary");
        expect(saves()).toHaveLength(2);
      });

      it("asks for the master password of a login that requires it, and sends it with the choice", async () => {
        await init({ masterPasswordRequired: true });

        click(".inline-menu-fill-confirm-button--secondary");
        expect(title()).toBe("Login a · user-a");
        const input = container().querySelector<HTMLInputElement>(
          ".inline-menu-master-password-input",
        );
        input.value = "correct horse";
        input.dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", bubbles: true }));

        expect(saves()).toEqual([
          expect.objectContaining({
            inlineMenuCipherId: "passkey-login-0",
            masterPassword: "correct horse",
          }),
        ]);
      });
    });

    describe("a notice about a passkey request", () => {
      const open = async (notice: Record<string, unknown>) => {
        const now = jest.spyOn(globalThis.performance, "now").mockReturnValue(0);
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            portKey,
            passkeyNotice: notice,
          }),
        );
        await flushPromises();
        now.mockReturnValue(1000);
        return [
          ...autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll<HTMLButtonElement>(
            ".inline-menu-passkey-notice button",
          ),
        ];
      };

      afterEach(() => {
        jest.restoreAllMocks();
      });

      it("says what happened, names the item, and offers the device or Close", async () => {
        const buttons = await open({
          messageKey: "passkeyAlreadyExists",
          detail: "Example · me",
          canUseDevice: true,
        });
        const container = autofillInlineMenuList["inlineMenuListContainer"];

        expect(container.querySelector(".inline-menu-fill-confirm-title").textContent).toBe(
          "passkeyAlreadyExists",
        );
        expect(container.querySelector(".inline-menu-fill-confirm-subtitle").textContent).toBe(
          "Example · me",
        );
        expect(buttons.map((b) => b.textContent)).toEqual(["useDeviceOrHardwareKey", "close"]);

        buttons[0].dispatchEvent(new Event("click"));
        expect(globalThis.parent.postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({ command: "answerInlineMenuPasskeyNotice", useDevice: true }),
          expectedOrigin,
        );
        buttons[1].dispatchEvent(new Event("click"));
        expect(globalThis.parent.postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({ command: "answerInlineMenuPasskeyNotice", useDevice: false }),
          expectedOrigin,
        );
      });

      it("only offers Close when the browser cannot take the request", async () => {
        const buttons = await open({
          messageKey: "noPasskeysFoundForThisApplication",
          canUseDevice: false,
        });

        expect(buttons.map((b) => b.textContent)).toEqual(["close"]);
      });
    });

    describe("a list that is already open when a registration starts", () => {
      it("turns into the question", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            portKey,
          }),
        );
        await flushPromises();

        postWindowMessage({
          command: "showInlineMenuPasskeyRegistration",
          token: "test-token",
          passkeyRegistration: { credentialName: "Example", userName: "me", logins: [] },
        });

        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".inline-menu-passkey-registration",
          ),
        ).not.toBeNull();
      });
    });

    describe("the second password of a locked card", () => {
      beforeEach(async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            portKey,
            inlineMenuFillType: CipherType.Card,
            ciphers: [
              createAutofillOverlayCipherDataMock(1, {
                type: CipherType.Card,
                name: "Card",
                card: "Visa, *1111 🔒",
                login: null,
              }),
            ],
          }),
        );
        await flushPromises();
        postWindowMessage({
          command: "showInlineMenuSecondPasswordPrompt",
          inlineMenuCipherId: "1",
          token: "test-token",
        });
      });

      it("confirms a first fill without posting the preview back", () => {
        postWindowMessage({
          command: "showInlineMenuSecondPasswordPrompt",
          inlineMenuCipherId: "1",
          token: "test-token",
          preview: { number: "4111111111111111", code: "123", expMonth: "09", expYear: "2031" },
        });
        const container = autofillInlineMenuList["inlineMenuListContainer"];
        expect(container.textContent).toContain("cardLockVerify");
        expect(container.textContent).toContain("09/2031");
        expect(container.querySelector<HTMLInputElement>("input[type=password]").hidden).toBe(true);
        container
          .querySelector<HTMLButtonElement>(".inline-menu-fill-confirm-button--primary")
          .click();
        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "confirmInlineMenuSecondPassword",
            inlineMenuCipherId: "1",
            confirmCard: true,
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("sends the second password over the menu channel and clears the input for retries", () => {
        const container = autofillInlineMenuList["inlineMenuListContainer"];
        const input = container.querySelector<HTMLInputElement>("input[type=password]");
        const submit = container.querySelector<HTMLButtonElement>(
          ".inline-menu-fill-confirm-button--primary",
        );
        expect(input.placeholder).toBe("inlineMenuSecondPassword");
        expect(container.querySelector(".inline-menu-fill-confirm-title").textContent).toBe("Card");
        input.value = "attempt";
        input.dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", bubbles: true }));
        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "confirmInlineMenuSecondPassword",
            inlineMenuCipherId: "1",
            secondPassword: "attempt",
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
        expect(input.value).toBe("");
        expect(submit.disabled).toBe(true);
        postWindowMessage({ command: "inlineMenuSecondPasswordRejected", token: "test-token" });
        expect(submit.disabled).toBe(false);
        expect(container.querySelector(".inline-menu-master-password-error").textContent).toBe(
          "inlineMenuSecondPasswordInvalid",
        );
      });

      it("cancels the pending request on Back", () => {
        const input =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector<HTMLInputElement>(
            "input[type=password]",
          );
        input.value = "unfinished";
        autofillInlineMenuList["inlineMenuListContainer"]
          .querySelector<HTMLButtonElement>(".inline-menu-fill-confirm-button--text")
          .click();
        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ command: "cancelInlineMenuSecondPassword" }),
          expectedOrigin,
        );
        expect(input.value).toBe("");
      });
    });

    describe("an item that requires the master password", () => {
      beforeEach(() => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            portKey,
          }),
        );
      });

      it("is confirmed in the list: the panel names the item and sends the password with the choice", () => {
        const cipher = autofillInlineMenuList["ciphers"][0];

        postWindowMessage({
          command: "showInlineMenuMasterPasswordPrompt",
          token: "test-token",
          inlineMenuCipherId: cipher.id,
          usePasskey: true,
        });

        const container = autofillInlineMenuList["inlineMenuListContainer"];
        expect(container.querySelector(".inline-menu-fill-confirm-title").textContent).toBe(
          cipher.name,
        );
        const input = container.querySelector<HTMLInputElement>(
          ".inline-menu-master-password-input",
        );
        input.value = "correct horse";
        input.dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", bubbles: true }));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "confirmInlineMenuMasterPassword",
            inlineMenuCipherId: cipher.id,
            usePasskey: true,
            masterPassword: "correct horse",
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("cancels the loader focus check while the user types a master password", () => {
        jest.useFakeTimers();
        try {
          const cipher = autofillInlineMenuList["ciphers"][0];
          autofillInlineMenuList["triggerFillCipherClickEvent"](cipher, true);
          postWindowMessage({
            command: "showInlineMenuMasterPasswordPrompt",
            token: "test-token",
            inlineMenuCipherId: cipher.id,
            usePasskey: true,
          });
          jest.advanceTimersByTime(5000);
          expect(globalThis.parent.postMessage).not.toHaveBeenCalledWith(
            expect.objectContaining({ command: "checkAutofillInlineMenuButtonFocused" }),
            expectedOrigin,
          );
        } finally {
          jest.useRealTimers();
        }
      });

      it("goes back to the list on Back", () => {
        const cipher = autofillInlineMenuList["ciphers"][0];
        postWindowMessage({
          command: "showInlineMenuMasterPasswordPrompt",
          token: "test-token",
          inlineMenuCipherId: cipher.id,
        });

        autofillInlineMenuList["inlineMenuListContainer"]
          .querySelector(".inline-menu-fill-confirm-button--text")
          .dispatchEvent(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "refreshOverlayCiphers", portKey, token: "test-token" },
          expectedOrigin,
        );
      });

      it("ignores a request for an item that is not in the list", () => {
        postWindowMessage({
          command: "showInlineMenuMasterPasswordPrompt",
          token: "test-token",
          inlineMenuCipherId: "not-in-the-list",
        });

        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".inline-menu-master-password-input",
          ),
        ).toBeNull();
      });
    });

    describe("the inline menu with an empty list of ciphers", () => {
      beforeEach(() => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            portKey,
          }),
        );
      });

      it("creates the views for the no results inline menu that should be filled by a login cipher", () => {
        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("creates the views for the no results inline menu that should be filled by a card cipher", () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            inlineMenuFillType: CipherType.Card,
            portKey,
          }),
        );

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("creates the views for the no results inline menu that should be filled by an identity cipher", () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            inlineMenuFillType: CipherType.Identity,
            portKey,
          }),
        );

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("creates the views for the no results inline menu that does not have a fill by cipher type", () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Unlocked,
            ciphers: [],
            inlineMenuFillType: undefined,
            portKey,
          }),
        );

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("allows the user to add a vault item", () => {
        const addVaultItemButton =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#new-item-button");

        addVaultItemButton.dispatchEvent(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "addNewVaultItem",
            portKey,
            addNewCipherType: CipherType.Login,
            token: "test-token",
          },
          expectedOrigin,
        );
      });
    });

    describe("the show all items button for a filtered list", () => {
      const getShowAllItemsButton = () =>
        autofillInlineMenuList["inlineMenuListContainer"].querySelector("#show-all-items-button");

      beforeEach(() => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock());
      });

      it("does not render the button when the list is not filtered", async () => {
        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [createAutofillOverlayCipherDataMock(1)],
          token: "test-token",
        });
        await flushPromises();

        expect(getShowAllItemsButton()).toBeNull();
      });

      it("renders the button when the list is filtered, including when nothing matches", async () => {
        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [createAutofillOverlayCipherDataMock(1)],
          inlineMenuFilterIsActive: true,
          token: "test-token",
        });
        await flushPromises();
        expect(getShowAllItemsButton()).not.toBeNull();

        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [],
          inlineMenuFilterIsActive: true,
          token: "test-token",
        });
        await flushPromises();
        expect(getShowAllItemsButton()).not.toBeNull();
        expect(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#new-item-button"),
        ).not.toBeNull();
      });

      describe("keyboard navigation when the filter matches nothing", () => {
        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              ciphers: [],
              inlineMenuFilterIsActive: true,
              portKey,
            }),
          );
          await flushPromises();
        });

        it("moves focus from the new item button to the button on ArrowDown and ArrowUp", () => {
          const newItemButton = autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            "#new-item-button",
          ) as HTMLElement;
          const showAllItemsButton = getShowAllItemsButton() as HTMLElement;
          jest.spyOn(showAllItemsButton, "focus");

          newItemButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
          newItemButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect(showAllItemsButton.focus).toHaveBeenCalledTimes(2);
        });

        it("moves focus from the button to the new item button on ArrowDown and ArrowUp", () => {
          const newItemButton = autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            "#new-item-button",
          ) as HTMLElement;
          const showAllItemsButton = getShowAllItemsButton() as HTMLElement;
          jest.spyOn(newItemButton, "focus");

          showAllItemsButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
          showAllItemsButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect(newItemButton.focus).toHaveBeenCalledTimes(2);
        });
      });

      describe("keyboard navigation", () => {
        let fillCipherElements: NodeListOf<HTMLElement>;

        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              inlineMenuFilterIsActive: true,
              portKey,
            }),
          );
          await flushPromises();
          fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll<HTMLElement>(
              ".fill-cipher-button",
            );
        });

        it("focuses the button when ArrowDown is pressed on the last cipher", () => {
          const showAllItemsButton = getShowAllItemsButton() as HTMLElement;
          jest.spyOn(showAllItemsButton, "focus");

          fillCipherElements[fillCipherElements.length - 1].dispatchEvent(
            new KeyboardEvent("keyup", { code: "ArrowDown" }),
          );

          expect(showAllItemsButton.focus).toHaveBeenCalled();
        });

        it("focuses the button when ArrowUp is pressed on the first cipher", () => {
          const showAllItemsButton = getShowAllItemsButton() as HTMLElement;
          jest.spyOn(showAllItemsButton, "focus");

          fillCipherElements[0].dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect(showAllItemsButton.focus).toHaveBeenCalled();
        });

        it("moves focus to the first cipher on ArrowDown and the last cipher on ArrowUp", () => {
          const showAllItemsButton = getShowAllItemsButton() as HTMLElement;
          jest.spyOn(fillCipherElements[0], "focus");
          jest.spyOn(fillCipherElements[fillCipherElements.length - 1], "focus");

          showAllItemsButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
          showAllItemsButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect(fillCipherElements[0].focus).toHaveBeenCalled();
          expect(fillCipherElements[fillCipherElements.length - 1].focus).toHaveBeenCalled();
        });
      });

      it("asks the background to show all items when clicked", async () => {
        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [createAutofillOverlayCipherDataMock(1)],
          inlineMenuFilterIsActive: true,
          token: "test-token",
        });
        await flushPromises();

        getShowAllItemsButton().dispatchEvent(new Event("click"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ command: "showAllInlineMenuItems", token: "test-token" }),
          expectedOrigin,
        );
      });
    });

    describe("whole-vault search", () => {
      const container = () => autofillInlineMenuList["inlineMenuListContainer"];
      const searchInput = () =>
        container().querySelector(".inline-menu-search-input") as HTMLInputElement;
      const searchButton = () => container().querySelector("#search-vault-button") as HTMLElement;
      const postedCommands = (command: string) =>
        (globalThis.parent.postMessage as jest.Mock).mock.calls
          .map(([message]) => message)
          .filter((message) => message.command === command);
      const searchResult = (index: number, pageMatch: boolean, savedHost?: string) =>
        createAutofillOverlayCipherDataMock(index, {
          id: `inline-menu-search-1-${index}`,
          login: { username: `username${index}`, passkey: null },
          searchResult: { pageMatch, savedHost },
        });
      const sendResults = async (ciphers: InlineMenuCipherData[], hasMore = false) => {
        const [request] = postedCommands("searchInlineMenuCiphers").slice(-1);
        postWindowMessage({
          command: "updateAutofillInlineMenuListSearchResults",
          requestId: request.requestId,
          ciphers,
          hasMore,
          token: "test-token",
        });
        await flushPromises();
      };
      const enterSearch = async () => {
        searchButton().dispatchEvent(new MouseEvent("click"));
        await flushPromises();
      };

      beforeEach(() => {
        jest.useFakeTimers();
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it("offers no search unless the background enables it", async () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
        await flushPromises();

        expect(searchButton()).toBeNull();
        expect(container().querySelector(".inline-menu-search")).toBeNull();
      });

      it("adds a Search vault footer that shares its row with Show all items", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            searchEnabled: true,
            inlineMenuFilterIsActive: true,
            portKey,
          }),
        );
        await flushPromises();

        const footer = searchButton().parentElement;
        expect(footer.classList).toContain("inline-menu-list-button-container--split");
        expect(footer.querySelector("#show-all-items-button")).not.toBeNull();
        expect(container().querySelectorAll(".inline-menu-list-button-container")).toHaveLength(1);
        // Nothing takes focus when the menu opens.
        expect(container().querySelector(".inline-menu-search-input")).toBeNull();
      });

      it("shows search on card fields only when the list is long", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            searchEnabled: true,
            inlineMenuFillType: CipherType.Card,
            ciphers: [
              createAutofillOverlayCipherDataMock(1),
              createAutofillOverlayCipherDataMock(2),
            ],
            portKey,
          }),
        );
        await flushPromises();

        expect(searchButton()).toBeNull();
      });

      it("shows the search box, the empty message and New login when nothing matches the page", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            searchEnabled: true,
            searchEmptyMessage: "No saved logins for rates.example.com",
            ciphers: [],
            portKey,
          }),
        );
        await flushPromises();

        expect(searchInput()).not.toBeNull();
        expect(globalThis.document.activeElement).not.toBe(autofillInlineMenuList);
        expect(container().querySelector(".no-items").textContent).toBe(
          "No saved logins for rates.example.com",
        );
        expect(container().querySelector("#new-item-button")).not.toBeNull();
      });

      describe("search mode", () => {
        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({ searchEnabled: true, portKey }),
          );
          await flushPromises();
          await enterSearch();
        });

        it("restores the query and results on Back from a master password prompt", async () => {
          searchInput().value = "user";
          searchInput().dispatchEvent(new Event("input"));
          jest.advanceTimersByTime(150);
          const cipher = searchResult(2, true);
          await sendResults([cipher]);
          postWindowMessage({
            command: "showInlineMenuMasterPasswordPrompt",
            token: "test-token",
            inlineMenuCipherId: cipher.id,
          });
          container()
            .querySelector<HTMLButtonElement>(".inline-menu-fill-confirm-button--text")
            .click();
          postWindowMessage({
            command: "updateAutofillInlineMenuListCiphers",
            ciphers: [],
            token: "test-token",
          });
          expect(container().querySelector(".inline-menu-master-password-input")).toBeNull();
          expect(searchInput().value).toBe("user");
          expect(container().querySelector(".cipher-name").textContent).toBe("username2");
        });

        it("asks for suggestions right away and hides the footers", () => {
          expect(postedCommands("searchInlineMenuCiphers")).toEqual([
            expect.objectContaining({ query: "", requestId: 1 }),
          ]);
          expect(container().classList).toContain("inline-menu-list-container--search");
          expect(container().querySelector(".inline-menu-list-button-container")).toBeNull();
        });

        it("debounces typing before it searches", () => {
          searchInput().value = "git";
          searchInput().dispatchEvent(new Event("input"));
          searchInput().value = "gith";
          searchInput().dispatchEvent(new Event("input"));
          expect(postedCommands("searchInlineMenuCiphers")).toHaveLength(1);

          jest.advanceTimersByTime(150);

          expect(postedCommands("searchInlineMenuCiphers")).toEqual([
            expect.objectContaining({ query: "" }),
            expect.objectContaining({ query: "gith", requestId: 2 }),
          ]);
        });

        it("waits for an input method to finish composing", () => {
          searchInput().value = "zh";
          searchInput().dispatchEvent(new InputEvent("input", { isComposing: true }));
          jest.advanceTimersByTime(150);
          expect(postedCommands("searchInlineMenuCiphers")).toHaveLength(1);

          searchInput().value = "中";
          searchInput().dispatchEvent(new CompositionEvent("compositionend"));
          jest.advanceTimersByTime(150);

          expect(postedCommands("searchInlineMenuCiphers")[1]).toEqual(
            expect.objectContaining({ query: "中" }),
          );
        });

        it("shows results with the saved host and drops stale responses", async () => {
          postWindowMessage({
            command: "updateAutofillInlineMenuListSearchResults",
            requestId: 99,
            ciphers: [searchResult(9, false, "stale.example.com")],
            hasMore: false,
            token: "test-token",
          });
          await flushPromises();
          expect(container().querySelector(".fill-cipher-button")).toBeNull();

          await sendResults([
            searchResult(1, true),
            searchResult(2, false, "github.com"),
            searchResult(3, false),
          ]);

          const subtitles = Array.from(container().querySelectorAll(".cipher-subtitle")).map(
            (element) => element.textContent,
          );
          expect(subtitles).toEqual([
            "website login 1",
            "website login 2 · github.com",
            `website login 3 · ${overlayPagesTranslations.inlineMenuNoWebsiteSaved}`,
          ]);
        });

        it("shows the narrow-results hint when capped and the no-match message when empty", async () => {
          await sendResults([searchResult(1, false, "a.example.com")], true);
          expect(container().querySelector(".inline-menu-list-search-hint")).not.toBeNull();

          searchInput().value = "zzz";
          searchInput().dispatchEvent(new Event("input"));
          jest.advanceTimersByTime(150);
          await sendResults([]);

          expect(container().querySelector(".no-items").textContent).toBe(
            overlayPagesTranslations.noItemsMatchSearch,
          );
        });

        it("keeps the search view when the background pushes page ciphers", async () => {
          await sendResults([searchResult(1, false, "github.com")]);

          postWindowMessage({
            command: "updateAutofillInlineMenuListCiphers",
            ciphers: [createAutofillOverlayCipherDataMock(5)],
            searchEnabled: true,
            token: "test-token",
          });
          await flushPromises();

          expect(searchInput()).not.toBeNull();
          expect(container().querySelector(".cipher-subtitle").textContent).toBe(
            "website login 1 · github.com",
          );
        });

        it("fills a result that matches the page and asks to confirm one that does not", async () => {
          await sendResults([searchResult(1, true), searchResult(2, false, "github.com")]);
          const buttons = container().querySelectorAll(".fill-cipher-button");

          buttons[0].dispatchEvent(new MouseEvent("click"));
          buttons[1].dispatchEvent(new MouseEvent("click"));

          expect(postedCommands("fillAutofillInlineMenuCipher")).toEqual([
            expect.objectContaining({ inlineMenuCipherId: "inline-menu-search-1-1" }),
          ]);
          expect(postedCommands("requestInlineMenuFillConfirmation")).toEqual([
            expect.objectContaining({ inlineMenuCipherId: "inline-menu-search-1-2" }),
          ]);
        });

        it("clears the text on Escape, then lets Escape close the menu", async () => {
          searchInput().value = "git";
          const first = new KeyboardEvent("keydown", {
            code: "Escape",
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          searchInput().dispatchEvent(first);

          expect(first.defaultPrevented).toBe(true);
          expect(searchInput().value).toBe("");
          // Earlier lists in this suite also listen on the document, so count only this test's posts.
          expect(postedCommands("redirectAutofillInlineMenuFocusOut")).toHaveLength(0);

          const second = new KeyboardEvent("keydown", {
            code: "Escape",
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          searchInput().dispatchEvent(second);
          expect(postedCommands("redirectAutofillInlineMenuFocusOut").length).toBeGreaterThan(0);
          expect(postedCommands("redirectAutofillInlineMenuFocusOut")[0]).toEqual(
            expect.objectContaining({ direction: "current" }),
          );
        });

        it("moves between the search box and the results with the arrow keys", async () => {
          await sendResults([searchResult(1, true), searchResult(2, true)]);
          const firstButton = container().querySelector(".fill-cipher-button") as HTMLElement;
          jest.spyOn(firstButton, "focus");
          jest.spyOn(searchInput(), "focus");

          searchInput().dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
          firstButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect(firstButton.focus).toHaveBeenCalled();
          expect(searchInput().focus).toHaveBeenCalled();
        });

        it("leaves Escape and the arrow keys to an input method while it composes", () => {
          searchInput().value = "zhong";
          const composing = new KeyboardEvent("keydown", {
            code: "Escape",
            bubbles: true,
            cancelable: true,
            composed: true,
            isComposing: true,
          });

          searchInput().dispatchEvent(composing);

          expect(composing.defaultPrevented).toBe(false);
          expect(searchInput().value).toBe("zhong");
          expect(postedCommands("redirectAutofillInlineMenuFocusOut")).toHaveLength(0);
        });

        it("fills the first result on Enter once the latest results arrive", async () => {
          searchInput().value = "git";
          searchInput().dispatchEvent(new Event("input"));
          searchInput().dispatchEvent(new KeyboardEvent("keydown", { code: "Enter" }));
          await sendResults([searchResult(1, true)]);

          expect(postedCommands("fillAutofillInlineMenuCipher")).toEqual([
            expect.objectContaining({ inlineMenuCipherId: "inline-menu-search-1-1" }),
          ]);
        });
      });

      it("shows the suggestions when the empty state's search box gets focus", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            searchEnabled: true,
            searchEmptyMessage: "No saved logins for rates.example.com",
            ciphers: [],
            portKey,
          }),
        );
        await flushPromises();
        expect(postedCommands("searchInlineMenuCiphers")).toHaveLength(0);

        searchInput().dispatchEvent(new FocusEvent("focus"));

        expect(postedCommands("searchInlineMenuCiphers")).toEqual([
          expect.objectContaining({ query: "", requestId: 1 }),
        ]);
        // The message and footer stay until the suggestions replace them, so the menu keeps its height.
        expect(container().querySelector(".no-items")).not.toBeNull();
        expect(container().querySelector("#new-item-button")).not.toBeNull();
      });

      it("gives the search empty message one style in and out of search mode", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            searchEnabled: true,
            searchEmptyMessage: "No saved logins for rates.example.com",
            ciphers: [],
            portKey,
          }),
        );
        await flushPromises();
        expect(container().querySelector(".no-items").classList).toContain(
          "inline-menu-list-message--search",
        );

        searchInput().dispatchEvent(new FocusEvent("focus"));
        await sendResults([]);

        expect(container().querySelector(".no-items").classList).toContain(
          "inline-menu-list-message--search",
        );
        expect(container().querySelectorAll(".no-items")).toHaveLength(1);
      });

      describe("the other sites heading in search mode", () => {
        const headings = () =>
          Array.from(container().querySelectorAll(".inline-menu-list-heading--other-sites"));
        const otherSiteResult = (index: number, host: string) =>
          createAutofillOverlayCipherDataMock(index, {
            id: `inline-menu-search-1-${index}`,
            login: { username: `username${index}`, passkey: null, otherSite: { host } },
            searchResult: { pageMatch: true },
          });

        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              searchEnabled: true,
              otherSitesHeading: "Other example.com sites",
              ciphers: [
                createAutofillOverlayCipherDataMock(1),
                createAutofillOverlayCipherDataMock(2, {
                  login: {
                    username: "username2",
                    passkey: null,
                    otherSite: { host: "drop.example.com" },
                  },
                }),
              ],
              portKey,
            }),
          );
          await flushPromises();
          await enterSearch();
        });

        it("keeps the heading in the suggestions, before the first other-site row", async () => {
          await sendResults([
            searchResult(1, true),
            otherSiteResult(2, "drop.example.com"),
            searchResult(3, false, "rates.example.com"),
          ]);

          const items = Array.from(container().querySelector(".inline-menu-list-actions").children);
          expect(headings()).toHaveLength(1);
          expect(items.indexOf(headings()[0])).toBe(1);
        });

        it("starts the group with a same-domain suggestion that is not a page match", async () => {
          await sendResults([searchResult(1, true), searchResult(3, false, "rates.example.com")]);

          const items = Array.from(container().querySelector(".inline-menu-list-actions").children);
          expect(headings()).toHaveLength(1);
          expect(items.indexOf(headings()[0])).toBe(1);
        });

        it("shows no heading for typed results", async () => {
          searchInput().value = "drop";
          searchInput().dispatchEvent(new Event("input"));
          jest.advanceTimersByTime(150);
          await sendResults([otherSiteResult(2, "drop.example.com")]);

          expect(headings()).toHaveLength(0);
        });
      });

      it("splits the subtitle of a result saved elsewhere so the host is never cut first", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({ searchEnabled: true, portKey }),
        );
        await flushPromises();
        await enterSearch();
        await sendResults([searchResult(1, true), searchResult(2, false, "drop.lvh.me:8811")]);

        const subtitles = container().querySelectorAll(".cipher-subtitle");
        expect(subtitles[0].classList).not.toContain("cipher-subtitle--split");
        expect(subtitles[1].querySelector(".cipher-subtitle-user").textContent).toBe(
          "website login 2",
        );
        expect(subtitles[1].querySelector(".cipher-subtitle-host").textContent).toBe(
          " · drop.lvh.me:8811",
        );
        expect(subtitles[1].getAttribute("title")).toBe("website login 2 · drop.lvh.me:8811");
      });

      it("starts searching when a letter is typed on a list row", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({ searchEnabled: true, portKey }),
        );
        await flushPromises();
        const row = container().querySelector(".fill-cipher-button") as HTMLElement;

        row.dispatchEvent(
          new KeyboardEvent("keydown", { key: "g", bubbles: true, cancelable: true }),
        );

        expect(searchInput().value).toBe("g");
        expect(postedCommands("searchInlineMenuCiphers")).toEqual([
          expect.objectContaining({ query: "g" }),
        ]);
      });

      describe("the fill confirmation panel", () => {
        const showPanel = async (overrides = {}) => {
          postWindowMessage({
            command: "showAutofillInlineMenuFillConfirmation",
            inlineMenuCipherId: "inline-menu-search-1-2",
            title: "Fill on rates.example.com?",
            savedFor: "Saved for github.com",
            canSaveUri: true,
            token: "test-token",
            ...overrides,
          });
          await flushPromises();
        };
        const panelButtons = () =>
          Array.from(
            container().querySelectorAll<HTMLButtonElement>(".inline-menu-fill-confirm-button"),
          );
        let now: number;

        beforeEach(async () => {
          now = 1000;
          jest.spyOn(globalThis.performance, "now").mockImplementation(() => now);
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({ searchEnabled: true, portKey }),
          );
          await flushPromises();
          await enterSearch();
          await sendResults([searchResult(1, true), searchResult(2, false, "github.com")]);
        });

        it("ignores a panel for an item the list does not show", async () => {
          await showPanel({ inlineMenuCipherId: "inline-menu-search-1-7" });

          expect(container().querySelector(".inline-menu-fill-confirm")).toBeNull();
        });

        it("shows both fill choices and Back, and ignores clicks for 400ms", async () => {
          await showPanel();

          expect(container().querySelector(".inline-menu-fill-confirm-title").textContent).toBe(
            "Fill on rates.example.com?",
          );
          expect(panelButtons().map((button) => button.textContent)).toEqual([
            overlayPagesTranslations.autofillAndSaveThisSite,
            overlayPagesTranslations.autofillOnly,
            overlayPagesTranslations.back,
          ]);

          panelButtons()[0].dispatchEvent(new MouseEvent("click"));
          expect(postedCommands("fillConfirmedInlineMenuCipher")).toHaveLength(0);

          now += 450;
          panelButtons()[0].dispatchEvent(new MouseEvent("click"));
          panelButtons()[1].dispatchEvent(new MouseEvent("click"));
          expect(postedCommands("fillConfirmedInlineMenuCipher")).toEqual([
            expect.objectContaining({
              inlineMenuCipherId: "inline-menu-search-1-2",
              saveUri: true,
            }),
            expect.objectContaining({
              inlineMenuCipherId: "inline-menu-search-1-2",
              saveUri: false,
            }),
          ]);
        });

        it("offers only Autofill only for an item that cannot be edited", async () => {
          await showPanel({ canSaveUri: false });

          expect(panelButtons().map((button) => button.textContent)).toEqual([
            overlayPagesTranslations.autofillOnly,
            overlayPagesTranslations.back,
          ]);
        });

        it("offers only Open item when the fill is blocked", async () => {
          await showPanel({ blockedReason: "reprompt" });
          now += 450;

          expect(container().querySelector(".inline-menu-fill-confirm-note").textContent).toBe(
            overlayPagesTranslations.inlineMenuRepromptFillBlocked,
          );
          panelButtons()[0].dispatchEvent(new MouseEvent("click"));
          expect(postedCommands("viewSelectedCipher")).toEqual([
            expect.objectContaining({ inlineMenuCipherId: "inline-menu-search-1-2" }),
          ]);
          expect(postedCommands("fillConfirmedInlineMenuCipher")).toHaveLength(0);
        });

        it("goes back to the results on Escape without closing the menu", async () => {
          await showPanel();
          const escape = new KeyboardEvent("keydown", {
            code: "Escape",
            bubbles: true,
            composed: true,
          });

          panelButtons()[0].dispatchEvent(escape);

          expect(container().querySelector(".inline-menu-fill-confirm")).toBeNull();
          expect(container().querySelectorAll(".fill-cipher-button")).toHaveLength(2);
          expect(postedCommands("redirectAutofillInlineMenuFocusOut")).toHaveLength(0);
        });
      });
    });

    describe("the other sites heading", () => {
      const otherSite = (index: number, host?: string) =>
        createAutofillOverlayCipherDataMock(index, {
          login: { username: `username${index}`, passkey: null, otherSite: { host } },
        });
      const headings = () =>
        Array.from(
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
            ".inline-menu-list-heading--other-sites",
          ),
        );
      const initWith = async (ciphers: InlineMenuCipherData[], otherSitesHeading?: string) => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({ ciphers, otherSitesHeading, portKey }),
        );
        await flushPromises();
      };

      it("puts the heading once, before the first cipher saved for another subdomain", async () => {
        await initWith(
          [
            createAutofillOverlayCipherDataMock(1),
            otherSite(2, "drop.example.com"),
            otherSite(3, "rates.example.com"),
          ],
          "Other example.com sites",
        );

        const items = Array.from(
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            ".inline-menu-list-actions",
          ).children,
        );
        expect(headings()).toHaveLength(1);
        expect(items.map((item) => item.textContent?.includes("Other example.com sites"))).toEqual([
          false,
          true,
          false,
          false,
        ]);
        expect(headings()[0].querySelector("button")).toBeNull();
      });

      it("shows the username and the saved host as the subtitle", async () => {
        await initWith([otherSite(2, "drop.example.com"), otherSite(3)], "Other example.com sites");

        const subtitles = Array.from(
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(".cipher-subtitle"),
        ).map((element) => element.textContent);
        expect(subtitles).toEqual(["website login 2 · drop.example.com", "website login 3"]);
        // the username leads each login row
        const names = Array.from(
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(".cipher-name"),
        ).map((element) => element.textContent);
        expect(names).toEqual(["username2", "username3"]);
      });

      it("splits the subtitle so a long username is shortened before the host", async () => {
        await initWith([otherSite(2, "drop.lvh.me:8811")], "Other example.com sites");

        const subtitle =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(".cipher-subtitle");
        expect(subtitle.classList).toContain("cipher-subtitle--split");
        expect(subtitle.querySelector(".cipher-subtitle-user").textContent).toBe("website login 2");
        expect(subtitle.querySelector(".cipher-subtitle-host").textContent).toBe(
          " · drop.lvh.me:8811",
        );
      });

      it("moves from the footer to the first and last logins past the heading", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            ciphers: [otherSite(2, "drop.example.com"), otherSite(3, "rates.example.com")],
            otherSitesHeading: "Other example.com sites",
            searchEnabled: true,
            portKey,
          }),
        );
        await flushPromises();
        const container = autofillInlineMenuList["inlineMenuListContainer"];
        const fillButtons = container.querySelectorAll<HTMLElement>(".fill-cipher-button");
        const footerButton = container.querySelector<HTMLElement>("#search-vault-button");
        jest.spyOn(fillButtons[0], "focus");
        jest.spyOn(fillButtons[1], "focus");

        footerButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
        expect(fillButtons[0].focus).toHaveBeenCalledTimes(1);

        footerButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));
        expect(fillButtons[1].focus).toHaveBeenCalledTimes(1);
      });

      it("puts the heading first when only other subdomains match", async () => {
        await initWith([otherSite(2, "drop.example.com")], "Other example.com sites");

        const list = autofillInlineMenuList["inlineMenuListContainer"].querySelector(
          ".inline-menu-list-actions",
        );
        expect(list.firstElementChild?.classList).toContain(
          "inline-menu-list-heading--other-sites",
        );
      });

      it("shows no heading without ciphers for other subdomains", async () => {
        await initWith([createAutofillOverlayCipherDataMock(1)], "Other example.com sites");

        expect(headings()).toHaveLength(0);
      });

      it("rebuilds the heading when the list updates", async () => {
        await initWith([otherSite(2, "drop.example.com")], "Other example.com sites");

        postWindowMessage({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [createAutofillOverlayCipherDataMock(1), otherSite(2, "drop.example.com")],
          otherSitesHeading: "Other example.com sites",
        });
        await flushPromises();

        expect(headings()).toHaveLength(1);
      });

      it("skips the heading with the arrow keys", async () => {
        await initWith(
          [createAutofillOverlayCipherDataMock(1), otherSite(2, "drop.example.com")],
          "Other example.com sites",
        );
        const fillButtons =
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll<HTMLElement>(
            ".fill-cipher-button",
          );
        jest.spyOn(fillButtons[0], "focus");
        jest.spyOn(fillButtons[1], "focus");

        fillButtons[0].dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
        expect(fillButtons[1].focus).toHaveBeenCalledTimes(1);
        expect(fillButtons[0].focus).not.toHaveBeenCalled();

        fillButtons[1].dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));
        expect(fillButtons[0].focus).toHaveBeenCalledTimes(1);
        expect(fillButtons[1].focus).toHaveBeenCalledTimes(1);
      });
    });

    describe("the list of ciphers for an authenticated user", () => {
      beforeEach(() => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock());
      });

      it("creates the view for a list of login ciphers", () => {
        const list = autofillInlineMenuList["ciphersList"];
        expect(list.querySelector(".inline-menu-list-heading")).toBeNull();
        expect(list.querySelector(".cipher-subtitle--passkey")).toBeNull();
        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("creates the view for a totp field", async () => {
        jest.spyOn(Date, "now").mockReturnValue(13000);

        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            inlineMenuFillType: CipherType.Login,
            ciphers: [
              createAutofillOverlayCipherDataMock(1, {
                type: CipherType.Login,
                login: {
                  totp: "123456",
                  totpField: true,
                },
              }),
            ],
          }),
        );

        await flushPromises();

        const cipherSubtitleElement = autofillInlineMenuList[
          "inlineMenuListContainer"
        ].querySelector('[data-testid="totp-code"]');

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
        expect(cipherSubtitleElement).not.toBeNull();
        expect(cipherSubtitleElement.textContent).toBe("123 456");
      });

      it("renders correctly when there are multiple TOTP elements with username displayed", async () => {
        jest.spyOn(Date, "now").mockReturnValue(13000);

        const totpCipher1 = createAutofillOverlayCipherDataMock(1, {
          type: CipherType.Login,
          login: {
            totp: "123456",
            totpField: true,
            username: "user1",
          },
        });

        const totpCipher2 = createAutofillOverlayCipherDataMock(2, {
          type: CipherType.Login,
          login: {
            totp: "654321",
            totpField: true,
            username: "user2",
          },
        });

        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            inlineMenuFillType: CipherType.Login,
            ciphers: [totpCipher1, totpCipher2],
          }),
        );

        await flushPromises();
        const checkSubtitleElement = (username: string) => {
          const subtitleElement = autofillInlineMenuList["inlineMenuListContainer"].querySelector(
            `span.cipher-subtitle[title="${username}"]`,
          );
          expect(subtitleElement).not.toBeNull();
          expect(subtitleElement.textContent).toBe(username);
        };

        checkSubtitleElement("user1");
        checkSubtitleElement("user2");

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("creates the views for a list of card ciphers", () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            inlineMenuFillType: CipherType.Card,
            ciphers: [
              createAutofillOverlayCipherDataMock(1, {
                type: CipherType.Card,
                card: "Visa, *4234",
                login: null,
                icon: {
                  imageEnabled: true,
                  icon: "bw-id-card card-visa",
                },
              }),
              createAutofillOverlayCipherDataMock(1, {
                type: CipherType.Card,
                card: "*2234",
                login: null,
                icon: {
                  imageEnabled: true,
                  icon: "bw-id-card card-visa",
                },
              }),
            ],
          }),
        );

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("creates the views for a list of identity ciphers", () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            inlineMenuFillType: CipherType.Card,
            ciphers: [
              createAutofillOverlayCipherDataMock(1, {
                type: CipherType.Identity,
                identity: { fullName: "firstName lastName" },
                login: null,
                icon: {
                  imageEnabled: true,
                  icon: "bwi-id-card",
                },
              }),
            ],
          }),
        );

        expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
      });

      it("loads ciphers on scroll one page at a time", () => {
        jest.useFakeTimers();
        autofillInlineMenuList["ciphersList"].scrollTop = 10;
        const originalListOfElements =
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(".cipher-container");

        autofillInlineMenuList["ciphersList"].dispatchEvent(new Event("scroll"));
        jest.runAllTimers();

        const updatedListOfElements =
          autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(".cipher-container");

        expect(originalListOfElements.length).toBe(6);
        expect(updatedListOfElements.length).toBe(8);
      });

      it("debounces the ciphers scroll handler", () => {
        jest.useFakeTimers();
        autofillInlineMenuList["ciphersList"].scrollTop = 10;
        autofillInlineMenuList["cipherListScrollDebounceTimeout"] = setTimeout(jest.fn, 0);
        const handleDebouncedScrollEventSpy = jest.spyOn(
          autofillInlineMenuList as any,
          "handleDebouncedScrollEvent",
        );

        autofillInlineMenuList["ciphersList"].dispatchEvent(new Event("scroll"));
        jest.advanceTimersByTime(100);
        autofillInlineMenuList["ciphersList"].dispatchEvent(new Event("scroll"));
        jest.advanceTimersByTime(100);
        autofillInlineMenuList["ciphersList"].dispatchEvent(new Event("scroll"));
        jest.advanceTimersByTime(400);

        expect(handleDebouncedScrollEventSpy).toHaveBeenCalledTimes(1);
      });

      describe("fill cipher button event listeners", () => {
        beforeEach(() => {
          postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
          jest.spyOn(autofillInlineMenuList as any, "isListHovered").mockReturnValue(true);
        });

        describe("filling a cipher", () => {
          it("allows the user to fill a cipher on click", () => {
            const fillCipherButton =
              autofillInlineMenuList["inlineMenuListContainer"].querySelector(
                ".fill-cipher-button",
              );

            fillCipherButton.dispatchEvent(new Event("click"));

            expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
              {
                command: "fillAutofillInlineMenuCipher",
                inlineMenuCipherId: "1",
                usePasskey: false,
                portKey,
                token: "test-token",
              },
              expectedOrigin,
            );
          });

          it("displays an `Authenticating` loader when a passkey cipher is filled", async () => {
            postWindowMessage(
              createInitAutofillInlineMenuListMessageMock({
                ciphers: [
                  createAutofillOverlayCipherDataMock(1, {
                    name: "https://example.com",
                    login: {
                      username: "username1",
                      passkey: {
                        rpName: "https://example.com",
                        userName: "username1",
                      },
                    },
                  }),
                ],
                portKey,
              }),
            );
            await flushPromises();

            const fillCipherButton =
              autofillInlineMenuList["inlineMenuListContainer"].querySelector(
                ".fill-cipher-button",
              );

            fillCipherButton.dispatchEvent(new Event("click"));

            expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
          });
        });

        it("allows the user to move keyboard focus to the next cipher element on ArrowDown", () => {
          const fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
              ".fill-cipher-button",
            );
          const firstFillCipherElement = fillCipherElements[0];
          const secondFillCipherElement = fillCipherElements[1];
          jest.spyOn(secondFillCipherElement as HTMLElement, "focus");

          firstFillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));

          expect((secondFillCipherElement as HTMLElement).focus).toHaveBeenCalled();
        });

        it("directs focus to the first item in the cipher list if no cipher is present after the current one when pressing ArrowDown and no new item button exists", () => {
          const fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
              ".fill-cipher-button",
            );
          const lastFillCipherElement = fillCipherElements[fillCipherElements.length - 1];
          const firstFillCipherElement = fillCipherElements[0];
          jest.spyOn(firstFillCipherElement as HTMLElement, "focus");

          lastFillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));

          expect((firstFillCipherElement as HTMLElement).focus).toHaveBeenCalled();
        });

        it("directs focus to the new item button if no cipher is present after the current one when pressing ArrowDown", async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              portKey,
              showInlineMenuAccountCreation: true,
            }),
          );
          await flushPromises();
          const fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
              ".fill-cipher-button",
            );
          const lastFillCipherElement = fillCipherElements[fillCipherElements.length - 1];
          jest.spyOn(autofillInlineMenuList["newItemButtonElement"], "focus");

          lastFillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));

          expect(autofillInlineMenuList["newItemButtonElement"].focus).toHaveBeenCalled();
        });

        it("allows the user to move keyboard focus to the previous cipher element on ArrowUp", () => {
          const fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
              ".fill-cipher-button",
            );
          const firstFillCipherElement = fillCipherElements[0];
          const secondFillCipherElement = fillCipherElements[1];
          jest.spyOn(firstFillCipherElement as HTMLElement, "focus");

          secondFillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect((firstFillCipherElement as HTMLElement).focus).toHaveBeenCalled();
        });

        it("directs focus to the last item in the cipher list if no cipher is present before the current one when pressing ArrowUp", () => {
          const fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
              ".fill-cipher-button",
            );
          const firstFillCipherElement = fillCipherElements[0];
          const lastFillCipherElement = fillCipherElements[fillCipherElements.length - 1];
          jest.spyOn(lastFillCipherElement as HTMLElement, "focus");

          firstFillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect((lastFillCipherElement as HTMLElement).focus).toHaveBeenCalled();
        });

        it("directs focus to the new item button if no cipher is present before the current one when pressing ArrowUp", async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              portKey,
              showInlineMenuAccountCreation: true,
            }),
          );
          await flushPromises();
          const fillCipherElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(
              ".fill-cipher-button",
            );
          const firstFillCipherElement = fillCipherElements[0];
          jest.spyOn(autofillInlineMenuList["newItemButtonElement"], "focus");

          firstFillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect(autofillInlineMenuList["newItemButtonElement"].focus).toHaveBeenCalled();
        });

        it("allows the user to move keyboard focus to the view cipher button on ArrowRight", () => {
          const cipherContainerElement =
            autofillInlineMenuList["inlineMenuListContainer"].querySelector(".cipher-container");
          const fillCipherElement = cipherContainerElement.querySelector(".fill-cipher-button");
          const viewCipherButton = cipherContainerElement.querySelector(".view-cipher-button");
          jest.spyOn(viewCipherButton as HTMLElement, "focus");

          fillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowRight" }));

          expect((viewCipherButton as HTMLElement).focus).toHaveBeenCalled();
        });

        it("ignores keyup events that do not include ArrowUp, ArrowDown, or ArrowRight", () => {
          const fillCipherElement =
            autofillInlineMenuList["inlineMenuListContainer"].querySelector(".fill-cipher-button");
          jest.spyOn(fillCipherElement as HTMLElement, "focus");

          fillCipherElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowLeft" }));

          expect((fillCipherElement as HTMLElement).focus).not.toHaveBeenCalled();
        });
      });

      describe("view cipher button event listeners", () => {
        beforeEach(() => {
          postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
        });

        it("allows the user to view a cipher on click", () => {
          const viewCipherButton =
            autofillInlineMenuList["inlineMenuListContainer"].querySelector(".view-cipher-button");

          viewCipherButton.dispatchEvent(new Event("click"));

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            {
              command: "viewSelectedCipher",
              inlineMenuCipherId: "1",
              portKey,
              token: "test-token",
            },
            expectedOrigin,
          );
        });

        it("allows the user to move keyboard focus to the current cipher element on ArrowLeft", () => {
          const cipherContainerElement =
            autofillInlineMenuList["inlineMenuListContainer"].querySelector(".cipher-container");
          const fillCipherButton = cipherContainerElement.querySelector(".fill-cipher-button");
          const viewCipherButton = cipherContainerElement.querySelector(".view-cipher-button");
          jest.spyOn(fillCipherButton as HTMLElement, "focus");

          viewCipherButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowLeft" }));

          expect((fillCipherButton as HTMLElement).focus).toHaveBeenCalled();
        });

        it("allows the user to move keyboard to the next cipher element on ArrowDown", () => {
          const cipherContainerElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(".cipher-container");
          const viewCipherButton = cipherContainerElements[0].querySelector(".view-cipher-button");
          const secondFillCipherButton =
            cipherContainerElements[1].querySelector(".fill-cipher-button");
          jest.spyOn(secondFillCipherButton as HTMLElement, "focus");

          viewCipherButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));

          expect((secondFillCipherButton as HTMLElement).focus).toHaveBeenCalled();
        });

        it("allows the user to move keyboard focus to the previous cipher element on ArrowUp", () => {
          const cipherContainerElements =
            autofillInlineMenuList["inlineMenuListContainer"].querySelectorAll(".cipher-container");
          const viewCipherButton = cipherContainerElements[1].querySelector(".view-cipher-button");
          const firstFillCipherButton =
            cipherContainerElements[0].querySelector(".fill-cipher-button");
          jest.spyOn(firstFillCipherButton as HTMLElement, "focus");

          viewCipherButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

          expect((firstFillCipherButton as HTMLElement).focus).toHaveBeenCalled();
        });

        it("ignores keyup events that do not include ArrowUp, ArrowDown, or ArrowRight", () => {
          const viewCipherButton =
            autofillInlineMenuList["inlineMenuListContainer"].querySelector(".view-cipher-button");
          jest.spyOn(viewCipherButton as HTMLElement, "focus");

          viewCipherButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowRight" }));

          expect((viewCipherButton as HTMLElement).focus).not.toHaveBeenCalled();
        });
      });

      describe("account creation elements", () => {
        let newVaultItemButtonSpy: HTMLButtonElement;

        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              inlineMenuFillType: CipherType.Login,
              showInlineMenuAccountCreation: true,
              portKey,
              ciphers: [
                createAutofillOverlayCipherDataMock(1, {
                  type: CipherType.Identity,
                  identity: { username: "username", fullName: "firstName lastName" },
                  login: null,
                  icon: {
                    imageEnabled: true,
                    icon: "bwi-id-card",
                  },
                }),
              ],
            }),
          );
          await flushPromises();
          newVaultItemButtonSpy = autofillInlineMenuList["newItemButtonElement"];
        });

        it("creates the inline menu account creation view", async () => {
          expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
          expect(newVaultItemButtonSpy).not.toBeUndefined();
        });

        it("allows for the creation of a new login cipher", () => {
          newVaultItemButtonSpy.dispatchEvent(new Event("click"));

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            {
              command: "addNewVaultItem",
              portKey,
              addNewCipherType: CipherType.Login,
              token: "test-token",
            },
            expectedOrigin,
          );
        });

        describe("keydown events on the add new vault item button", () => {
          it("ignores keydown events that are not ArrowDown or ArrowUp", () => {
            const fillCipherButton =
              autofillInlineMenuList["inlineMenuListContainer"].querySelector(
                ".fill-cipher-button",
              );
            jest.spyOn(fillCipherButton as HTMLElement, "focus");

            newVaultItemButtonSpy.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowRight" }));

            expect((fillCipherButton as HTMLElement).focus).not.toHaveBeenCalled();
          });

          it("focuses the first element of the cipher list when ArrowDown is pressed on the newItem button", () => {
            const fillCipherButton =
              autofillInlineMenuList["inlineMenuListContainer"].querySelector(
                ".fill-cipher-button",
              );
            jest.spyOn(fillCipherButton as HTMLElement, "focus");

            newVaultItemButtonSpy.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));

            expect((fillCipherButton as HTMLElement).focus).toHaveBeenCalled();
          });

          it("focuses the last element of the cipher list when ArrowUp is pressed on the newItem button", () => {
            const fillCipherButton =
              autofillInlineMenuList["inlineMenuListContainer"].querySelector(
                ".fill-cipher-button",
              );
            jest.spyOn(fillCipherButton as HTMLElement, "focus");

            newVaultItemButtonSpy.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowUp" }));

            expect((fillCipherButton as HTMLElement).focus).toHaveBeenCalled();
          });
        });
      });

      describe("creating a list of passkeys", () => {
        let passkeyCipher1: InlineMenuCipherData;
        let passkeyCipher2: InlineMenuCipherData;
        let passkeyCipher3: InlineMenuCipherData;
        let loginCipher1: InlineMenuCipherData;
        let loginCipher2: InlineMenuCipherData;
        let loginCipher3: InlineMenuCipherData;
        let loginCipher4: InlineMenuCipherData;
        const translations = {
          ...overlayPagesTranslations,
          logInWithPasskeyAriaLabel: "Log in with passkey",
          typePasskey: "Passkey",
        };

        beforeEach(() => {
          passkeyCipher1 = createAutofillOverlayCipherDataMock(1, {
            name: "https://example.com",
            login: {
              username: "username1",
              passkey: {
                rpName: "https://example.com",
                userName: "username1",
              },
            },
          });
          passkeyCipher2 = createAutofillOverlayCipherDataMock(2, {
            name: "https://example.com",
            login: {
              username: "",
              passkey: {
                rpName: "https://example.com",
                userName: "username2",
              },
            },
          });
          passkeyCipher3 = createAutofillOverlayCipherDataMock(3, {
            login: {
              username: "username3",
              passkey: {
                rpName: "https://example.com",
                userName: "username3",
              },
            },
          });
          loginCipher1 = createAutofillOverlayCipherDataMock(1, {
            login: {
              username: "username1",
              passkey: null,
            },
          });
          loginCipher2 = createAutofillOverlayCipherDataMock(2, {
            login: {
              username: "username2",
              passkey: null,
            },
          });
          loginCipher3 = createAutofillOverlayCipherDataMock(3, {
            login: {
              username: "username3",
              passkey: null,
            },
          });
          loginCipher4 = createAutofillOverlayCipherDataMock(4, {
            login: {
              username: "username4",
              passkey: null,
            },
          });
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              ciphers: [
                passkeyCipher1,
                passkeyCipher2,
                passkeyCipher3,
                loginCipher1,
                loginCipher2,
                loginCipher3,
                loginCipher4,
              ],
              translations,
              portKey,
            }),
          );
        });

        it("renders the passkeys list item views", () => {
          expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
        });

        it("marks only the passkey rows in a mixed list without section headings", () => {
          const list = autofillInlineMenuList["ciphersList"];
          expect(list.querySelector(".inline-menu-list-heading")).toBeNull();
          const rows = Array.from(list.querySelectorAll(".fill-cipher-button"));
          expect(
            rows.map((row) => row.querySelectorAll(".cipher-subtitle--passkey svg").length),
          ).toEqual([1, 1, 1, 0, 0, 0]);
          expect(rows[0].getAttribute("aria-label")).toBe(
            "Log in with passkey https://example.com",
          );
        });

        it.each([
          [0, true],
          [3, false],
        ] as const)(
          "uses the selected sign-in method for row %i of the same login",
          (index, usePasskey) => {
            const buttons =
              autofillInlineMenuList["ciphersList"].querySelectorAll(".fill-cipher-button");
            buttons[index].dispatchEvent(new Event("click"));

            expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
              expect.objectContaining({
                command: "fillAutofillInlineMenuCipher",
                inlineMenuCipherId: "1",
                usePasskey,
              }),
              expectedOrigin,
            );
          },
        );

        it("identifies a passkey without a username in a passkey-only list", async () => {
          const cipher = createAutofillOverlayCipherDataMock(1, {
            name: "example.com",
            login: { passkey: { rpName: "example.com", userName: "" } },
          });
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({
              ciphers: [cipher],
              translations,
              portKey,
            }),
          );
          await flushPromises();

          const list = autofillInlineMenuList["ciphersList"];
          expect(list.children).toHaveLength(1);
          expect(list.querySelector(".cipher-subtitle--passkey svg")).not.toBeNull();
          expect(list.querySelector(".cipher-subtitle--passkey").textContent).toBe("Passkey");
        });

        it("loads the remaining rows on scroll without adding headings", () => {
          jest.useFakeTimers();
          const list = autofillInlineMenuList["ciphersList"];
          expect(list.children).toHaveLength(6);
          list.scrollTop = 10;
          list.dispatchEvent(new Event("scroll"));
          jest.runAllTimers();

          expect(list.children).toHaveLength(7);
          expect(list.querySelectorAll(".fill-cipher-button")).toHaveLength(7);
        });

        it.each([
          ["ArrowDown", 2, 3],
          ["ArrowUp", 3, 2],
          ["ArrowDown", 5, 0],
        ] as const)("moves focus with %s from row %i to row %i", (code, from, to) => {
          const rows = autofillInlineMenuList["ciphersList"].querySelectorAll("li");
          const viewButton = rows[from].querySelector(".view-cipher-button");
          const fillButton = rows[to].querySelector<HTMLButtonElement>(".fill-cipher-button");
          jest.spyOn(fillButton, "focus");

          viewButton.dispatchEvent(new KeyboardEvent("keyup", { code }));

          expect(fillButton.focus).toHaveBeenCalled();
        });
      });
    });

    describe("the password generator view", () => {
      it("creates the views for the password generator", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            generatedPassword,
          }),
        );
        await flushPromises();

        expect(autofillInlineMenuList["passwordGeneratorContainer"]).toMatchSnapshot();
      });

      describe("generator options", () => {
        const options = {
          length: 14,
          uppercase: true,
          lowercase: true,
          number: true,
          special: false,
          lengthMin: 5,
          lengthMax: 128,
        };
        const container = () => autofillInlineMenuList["passwordGeneratorContainer"];
        const optionsButton = () =>
          container().querySelector<HTMLButtonElement>("#generator-options-button");
        const setToggle = (key: string) =>
          container().querySelector<HTMLButtonElement>(`[data-generator-set="${key}"]`);

        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({ generatedPassword, portKey }),
          );
          await flushPromises();
        });

        it("asks for the options when the options button is clicked, and shows them", async () => {
          optionsButton().dispatchEvent(new Event("click"));

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            { command: "getInlineMenuGeneratorOptions", portKey, token: "test-token" },
            expectedOrigin,
          );
          expect(optionsButton().getAttribute("aria-expanded")).toBe("true");

          postWindowMessage({
            command: "updateAutofillInlineMenuGeneratorOptions",
            generatorOptions: options,
            token: "test-token",
          });
          await flushPromises();

          const slider = container().querySelector<HTMLInputElement>("#generator-length");
          expect(slider.value).toBe("14");
          expect(slider.min).toBe("5");
          expect(slider.max).toBe("128");
          expect(setToggle("special").getAttribute("aria-pressed")).toBe("false");
          expect(setToggle("number").getAttribute("aria-pressed")).toBe("true");
        });

        it("saves a switched character set and a new length", async () => {
          optionsButton().dispatchEvent(new Event("click"));
          postWindowMessage({
            command: "updateAutofillInlineMenuGeneratorOptions",
            generatorOptions: options,
            token: "test-token",
          });
          await flushPromises();

          setToggle("special").dispatchEvent(new Event("click"));
          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            {
              command: "setInlineMenuGeneratorOptions",
              generatorOptions: { special: true },
              portKey,
              token: "test-token",
            },
            expectedOrigin,
          );

          const slider = container().querySelector<HTMLInputElement>("#generator-length");
          slider.value = "20";
          slider.dispatchEvent(new Event("change"));
          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            {
              command: "setInlineMenuGeneratorOptions",
              generatorOptions: { length: 20 },
              portKey,
              token: "test-token",
            },
            expectedOrigin,
          );
        });

        it("keeps the last character set on", async () => {
          optionsButton().dispatchEvent(new Event("click"));
          postWindowMessage({
            command: "updateAutofillInlineMenuGeneratorOptions",
            generatorOptions: { ...options, uppercase: false, number: false },
            token: "test-token",
          });
          await flushPromises();
          jest.mocked(globalThis.parent.postMessage).mockClear();

          setToggle("lowercase").dispatchEvent(new Event("click"));

          expect(setToggle("lowercase").getAttribute("aria-pressed")).toBe("true");
          expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
        });

        it("drops the options button when the generator is not the password generator", async () => {
          optionsButton().dispatchEvent(new Event("click"));
          postWindowMessage({
            command: "updateAutofillInlineMenuGeneratorOptions",
            generatorOptions: null,
            token: "test-token",
          });
          await flushPromises();

          expect(optionsButton()).toBeNull();
          expect(container().querySelector("#generator-options")).toBeNull();
        });
      });

      describe("fill generated password button event listeners", () => {
        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({ generatedPassword, portKey }),
          );
          await flushPromises();
        });

        it("triggers a fill of the generated password on click", () => {
          const fillGeneratedPasswordButton = autofillInlineMenuList[
            "passwordGeneratorContainer"
          ].querySelector(".fill-generated-password-button");

          fillGeneratedPasswordButton.dispatchEvent(new Event("click"));

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            { command: "fillGeneratedPassword", portKey, token: "test-token" },
            expectedOrigin,
          );
        });

        describe("keyup events on the fill generated password button", () => {
          it("skips acting on keyup events that have the shiftKey pressed in combination", () => {
            const fillGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".fill-generated-password-button");

            fillGeneratedPasswordButton.dispatchEvent(
              new KeyboardEvent("keyup", { code: "Space", shiftKey: true }),
            );

            expect(globalThis.parent.postMessage).not.toHaveBeenCalledWith(
              { command: "fillGeneratedPassword", portKey },
              expectedOrigin,
            );
          });

          it("triggers a fill of the generated password on keyup of the `Space` key", () => {
            const fillGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".fill-generated-password-button");

            fillGeneratedPasswordButton.dispatchEvent(
              new KeyboardEvent("keyup", { code: "Space" }),
            );

            expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
              { command: "fillGeneratedPassword", portKey, token: "test-token" },
              expectedOrigin,
            );
          });

          it("focuses the generator options button on `ArrowRight`", () => {
            const fillGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".fill-generated-password-button");
            const optionsButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".generator-options-button");
            jest.spyOn(optionsButton as HTMLElement, "focus");

            fillGeneratedPasswordButton.dispatchEvent(
              new KeyboardEvent("keyup", { code: "ArrowRight" }),
            );

            expect((optionsButton as HTMLElement).focus).toHaveBeenCalled();
          });
        });
      });

      describe("refresh generated password button event listeners", () => {
        beforeEach(async () => {
          postWindowMessage(
            createInitAutofillInlineMenuListMessageMock({ generatedPassword, portKey }),
          );
          await flushPromises();
        });

        it("triggers a refresh of the generated password on click", () => {
          const refreshGeneratedPasswordButton = autofillInlineMenuList[
            "passwordGeneratorContainer"
          ].querySelector(".refresh-generated-password-button");

          refreshGeneratedPasswordButton.dispatchEvent(new Event("click"));

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            { command: "refreshGeneratedPassword", portKey, token: "test-token" },
            expectedOrigin,
          );
        });

        describe("keyup events on the refresh generated password button", () => {
          it("skips acting on keyup events that have the shiftKey pressed in combination", () => {
            const refreshGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".refresh-generated-password-button");

            refreshGeneratedPasswordButton.dispatchEvent(
              new KeyboardEvent("keyup", { code: "Space", shiftKey: true }),
            );

            expect(globalThis.parent.postMessage).not.toHaveBeenCalledWith(
              { command: "refreshGeneratedPassword", portKey },
              expectedOrigin,
            );
          });

          it("triggers a refresh of the generated password on press of the `Space` key", () => {
            const refreshGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".refresh-generated-password-button");

            refreshGeneratedPasswordButton.dispatchEvent(
              new KeyboardEvent("keyup", { code: "Space" }),
            );

            expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
              { command: "refreshGeneratedPassword", portKey, token: "test-token" },
              expectedOrigin,
            );
          });

          it("focuses the generator options button on `ArrowLeft`", () => {
            const optionsButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".generator-options-button");
            const refreshGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".refresh-generated-password-button");
            jest.spyOn(optionsButton as HTMLElement, "focus");

            refreshGeneratedPasswordButton.dispatchEvent(
              new KeyboardEvent("keyup", { code: "ArrowLeft" }),
            );

            expect((optionsButton as HTMLElement).focus).toHaveBeenCalled();
          });

          it("moves from the options button to the fill button on `ArrowLeft`", () => {
            const fillGeneratedPasswordButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".fill-generated-password-button");
            const optionsButton = autofillInlineMenuList[
              "passwordGeneratorContainer"
            ].querySelector(".generator-options-button");
            jest.spyOn(fillGeneratedPasswordButton as HTMLElement, "focus");

            optionsButton.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowLeft" }));

            expect((fillGeneratedPasswordButton as HTMLElement).focus).toHaveBeenCalled();
          });
        });
      });
    });

    it("creates the build save login item view", async () => {
      postWindowMessage(
        createInitAutofillInlineMenuListMessageMock({
          showSaveLoginMenu: true,
          generatedPassword,
        }),
      );
      await flushPromises();

      expect(autofillInlineMenuList["inlineMenuListContainer"]).toMatchSnapshot();
    });
  });

  describe("global event listener handlers", () => {
    beforeEach(() => {
      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
    });

    it("does not post a `checkAutofillInlineMenuButtonFocused` message to the parent if the inline menu is currently focused", () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);

      postWindowMessage({ command: "checkAutofillInlineMenuListFocused", token: "test-token" });

      expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
    });

    it("does not post a `checkAutofillInlineMenuButtonFocused` message if the inline menu list is currently hovered", () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);
      jest
        .spyOn(autofillInlineMenuList["inlineMenuListContainer"], "querySelector")
        .mockReturnValue(autofillInlineMenuList["inlineMenuListContainer"]);

      postWindowMessage({ command: "checkAutofillInlineMenuListFocused", token: "test-token" });

      expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
    });

    it("triggers a recheck of the list focus state on mouseout", async () => {
      jest.spyOn(globalThis.document, "removeEventListener");
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);
      jest
        .spyOn(autofillInlineMenuList["inlineMenuListContainer"], "querySelector")
        .mockReturnValue(autofillInlineMenuList["inlineMenuListContainer"]);
      postWindowMessage({ command: "checkAutofillInlineMenuListFocused", token: "test-token" });
      await flushPromises();

      globalThis.document.dispatchEvent(new MouseEvent("mouseout"));
      expect(globalThis.document.removeEventListener).toHaveBeenCalledWith(
        "mouseout",
        autofillInlineMenuList["handleMouseOutEvent"],
      );
    });

    it("posts a `checkAutofillInlineMenuButtonFocused` message to the parent if the inline menu is not currently focused", () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);
      jest
        .spyOn(autofillInlineMenuList["inlineMenuListContainer"], "querySelector")
        .mockReturnValue(null);

      postWindowMessage({ command: "checkAutofillInlineMenuListFocused", token: "test-token" });

      expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
        { command: "checkAutofillInlineMenuButtonFocused", portKey, token: "test-token" },
        expectedOrigin,
      );
    });

    it("updates the list of ciphers", () => {
      postWindowMessage(createInitAutofillInlineMenuListMessageMock());
      const updateCiphersSpy = jest.spyOn(autofillInlineMenuList as any, "updateListItems");

      postWindowMessage({ command: "updateAutofillInlineMenuListCiphers", token: "test-token" });

      expect(updateCiphersSpy).toHaveBeenCalled();
    });

    describe("updating the password generator view", () => {
      let buildPasswordGeneratorSpy: jest.SpyInstance;
      let buildColorizedPasswordElementSpy: jest.SpyInstance;

      beforeEach(() => {
        buildPasswordGeneratorSpy = jest.spyOn(
          autofillInlineMenuList as any,
          "buildPasswordGenerator",
        );
        buildColorizedPasswordElementSpy = jest.spyOn(
          autofillInlineMenuList as any,
          "buildColorizedPasswordElement",
        );
      });

      it("skips updating the password generator if the user is not authed", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
          }),
        );
        await flushPromises();

        postWindowMessage({
          command: "updateAutofillInlineMenuGeneratedPassword",
          generatedPassword,
        });

        expect(buildColorizedPasswordElementSpy).not.toHaveBeenCalled();
      });

      it("skips update the password generator if the message does not contain a password", async () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock());
        await flushPromises();

        postWindowMessage({
          command: "updateAutofillInlineMenuGeneratedPassword",
          token: "test-token",
        });

        expect(buildColorizedPasswordElementSpy).not.toHaveBeenCalled();
      });

      it("builds the password generator if the colorized password element is not present", async () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock());
        await flushPromises();

        postWindowMessage({
          command: "updateAutofillInlineMenuGeneratedPassword",
          generatedPassword,
          token: "test-token",
        });

        expect(buildPasswordGeneratorSpy).toHaveBeenCalled();
      });

      it("replaces the colorized password element if it is present", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            generatedPassword,
          }),
        );
        await flushPromises();

        postWindowMessage({
          command: "updateAutofillInlineMenuGeneratedPassword",
          generatedPassword,
          token: "test-token",
        });

        expect(buildPasswordGeneratorSpy).toHaveBeenCalledTimes(1);
        expect(buildColorizedPasswordElementSpy).toHaveBeenCalledTimes(2);
      });
    });

    describe("displaying the save login view", () => {
      let buildSaveLoginInlineMenuSpy: jest.SpyInstance;

      beforeEach(() => {
        buildSaveLoginInlineMenuSpy = jest.spyOn(
          autofillInlineMenuList as any,
          "buildSaveLoginInlineMenu",
        );
      });

      it("skips displaying the save login item view if the user is not authenticated", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
          }),
        );
        await flushPromises();

        postWindowMessage({ command: "showSaveLoginInlineMenuList", token: "test-token" });

        expect(buildSaveLoginInlineMenuSpy).not.toHaveBeenCalled();
      });

      it("builds the save login item view", async () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock());
        await flushPromises();

        postWindowMessage({ command: "showSaveLoginInlineMenuList", token: "test-token" });

        expect(buildSaveLoginInlineMenuSpy).toHaveBeenCalled();
      });
    });

    describe("directing user focus into the inline menu list", () => {
      it("sets ARIA attributes that define the list as a `dialog` to screen reader users", () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
            cipherList: [],
          }),
        );
        const inlineMenuContainerSetAttributeSpy = jest.spyOn(
          autofillInlineMenuList["inlineMenuListContainer"],
          "setAttribute",
        );

        postWindowMessage({ command: "focusAutofillInlineMenuList", token: "test-token" });

        expect(inlineMenuContainerSetAttributeSpy).toHaveBeenCalledWith("role", "dialog");
        expect(inlineMenuContainerSetAttributeSpy).toHaveBeenCalledWith("aria-modal", "true");
      });

      it("focuses the unlock button element if the user is not authenticated", async () => {
        postWindowMessage(
          createInitAutofillInlineMenuListMessageMock({
            authStatus: AuthenticationStatus.Locked,
            cipherList: [],
          }),
        );
        await flushPromises();
        const unlockButton =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#unlock-button");
        jest.spyOn(unlockButton as HTMLElement, "focus");

        postWindowMessage({ command: "focusAutofillInlineMenuList", token: "test-token" });

        expect((unlockButton as HTMLElement).focus).toHaveBeenCalled();
      });

      it("focuses the new item button element if the cipher list is empty", async () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock({ ciphers: [] }));
        await flushPromises();
        const newItemButton =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector("#new-item-button");
        jest.spyOn(newItemButton as HTMLElement, "focus");

        postWindowMessage({ command: "focusAutofillInlineMenuList", token: "test-token" });

        expect((newItemButton as HTMLElement).focus).toHaveBeenCalled();
      });

      it("focuses the first cipher button element if the cipher list is populated", () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock());
        const firstCipherItem =
          autofillInlineMenuList["inlineMenuListContainer"].querySelector(".fill-cipher-button");
        jest.spyOn(firstCipherItem as HTMLElement, "focus");

        postWindowMessage({ command: "focusAutofillInlineMenuList", token: "test-token" });

        expect((firstCipherItem as HTMLElement).focus).toHaveBeenCalled();
      });
    });

    describe("blur event", () => {
      it("posts a message to the parent window indicating that the inline menu has lost focus", () => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));

        globalThis.dispatchEvent(new Event("blur"));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          { command: "autofillInlineMenuBlurred", portKey, token: "test-token" },
          expectedOrigin,
        );
      });
    });

    describe("keydown event", () => {
      beforeEach(() => {
        postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
      });

      it("skips redirecting keyboard focus when a KeyDown event triggers and the key is not a `Tab` or `Escape` key", () => {
        globalThis.document.dispatchEvent(new KeyboardEvent("keydown", { code: "test" }));

        expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
      });

      it("redirects the inline menu focus out to the previous element on KeyDown of the `Tab+Shift` keys", () => {
        globalThis.document.dispatchEvent(
          new KeyboardEvent("keydown", { code: "Tab", shiftKey: true }),
        );

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "redirectAutofillInlineMenuFocusOut",
            direction: "previous",
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("redirects the inline menu focus out to the next element on KeyDown of the `Tab` key", () => {
        globalThis.document.dispatchEvent(new KeyboardEvent("keydown", { code: "Tab" }));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "redirectAutofillInlineMenuFocusOut",
            direction: "next",
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });

      it("redirects the inline menu focus out to the current element on KeyDown of the `Escape` key", () => {
        globalThis.document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape" }));

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "redirectAutofillInlineMenuFocusOut",
            direction: "current",
            portKey,
            token: "test-token",
          },
          expectedOrigin,
        );
      });
    });
  });

  describe("handleResizeObserver", () => {
    beforeEach(() => {
      postWindowMessage(createInitAutofillInlineMenuListMessageMock({ portKey }));
    });

    it("ignores resize entries whose target is not the inline menu list", () => {
      const entries = [
        {
          target: mock<HTMLElement>(),
          contentRect: { height: 300 },
        },
      ];

      autofillInlineMenuList["handleResizeObserver"](entries as unknown as ResizeObserverEntry[]);

      expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
    });

    it("posts a message to update the inline menu list height if the list container is resized", () => {
      const entries = [
        {
          target: autofillInlineMenuList["inlineMenuListContainer"],
          contentRect: { height: 300 },
        },
      ];

      autofillInlineMenuList["handleResizeObserver"](entries as unknown as ResizeObserverEntry[]);

      expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
        {
          command: "updateAutofillInlineMenuListHeight",
          styles: { height: "300px" },
          portKey,
          token: "test-token",
        },
        expectedOrigin,
      );
    });
  });
});
