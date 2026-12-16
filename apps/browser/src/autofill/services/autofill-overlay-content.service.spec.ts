import { mock, MockProxy } from "jest-mock-extended";

import {
  AutofillTargetingRuleTypes,
  EVENTS,
  FormPurposeCategories,
} from "@bitwarden/common/autofill/constants";
import { CipherType } from "@bitwarden/common/vault/enums";

import { ModifyLoginCipherFormData } from "../background/abstractions/overlay-notifications.background";
import AutofillInit from "../content/autofill-init";
import { AutofillFieldQualifier } from "../enums/autofill-field.enums";
import {
  AutofillOverlayElement,
  InlineMenuAccountCreationFieldType,
  InlineMenuFillTypes,
  MAX_SUB_FRAME_DEPTH,
  RedirectFocusDirection,
} from "../enums/autofill-overlay.enum";
import AutofillField from "../models/autofill-field";
import AutofillForm from "../models/autofill-form";
import AutofillPageDetails from "../models/autofill-page-details";
import AutofillScript from "../models/autofill-script";
import { AutofillInlineMenuContentService } from "../overlay/inline-menu/abstractions/autofill-inline-menu-content.service";
import { createAutofillFieldMock } from "../spec/autofill-mocks";
import {
  flushPromises,
  mockQuerySelectorAllDefinedCall,
  postWindowMessage,
  sendMockExtensionMessage,
} from "../spec/testing-utils";
import { ElementWithOpId, FillableFormFieldElement, FormFieldElement } from "../types";
import { EventSecurity } from "../utils/event-security";

import { AutoFillConstants } from "./autofill-constants";
import { AutofillOverlayContentService } from "./autofill-overlay-content.service";
import DomElementVisibilityService from "./dom-element-visibility.service";
import { DomQueryService } from "./dom-query.service";
import { InlineMenuFieldQualificationService } from "./inline-menu-field-qualification.service";

const defaultWindowReadyState = document.readyState;
const defaultDocumentVisibilityState = document.visibilityState;

const mockRect = (rect: { left: number; top: number; width: number; height: number }) =>
  ({
    ...rect,
    x: rect.left,
    y: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  }) as DOMRectReadOnly;

describe("AutofillOverlayContentService", () => {
  let domQueryService: DomQueryService;
  let domElementVisibilityService: DomElementVisibilityService;
  let autofillInit: AutofillInit;
  let inlineMenuFieldQualificationService: InlineMenuFieldQualificationService;
  let inlineMenuContentService: MockProxy<AutofillInlineMenuContentService>;
  let autofillOverlayContentService: AutofillOverlayContentService;
  let sendExtensionMessageSpy: jest.SpyInstance;
  const sendResponseSpy = jest.fn();
  const mockQuerySelectorAll = mockQuerySelectorAllDefinedCall();

  beforeEach(async () => {
    // Mock EventSecurity to allow synthetic events in tests
    jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(true);

    inlineMenuFieldQualificationService = new InlineMenuFieldQualificationService();
    domQueryService = new DomQueryService();
    domElementVisibilityService = new DomElementVisibilityService();
    inlineMenuContentService = mock<AutofillInlineMenuContentService>();
    autofillOverlayContentService = new AutofillOverlayContentService(
      domQueryService,
      domElementVisibilityService,
      inlineMenuFieldQualificationService,
      inlineMenuContentService,
    );
    autofillInit = new AutofillInit(
      domQueryService,
      domElementVisibilityService,
      autofillOverlayContentService,
    );
    autofillInit.init();
    autofillOverlayContentService["showInlineMenuCards"] = true;
    autofillOverlayContentService["showInlineMenuIdentities"] = true;
    sendExtensionMessageSpy = jest
      .spyOn(autofillOverlayContentService as any, "sendExtensionMessage")
      .mockResolvedValue(undefined);
    Object.defineProperty(document, "readyState", {
      value: defaultWindowReadyState,
      writable: true,
    });
    Object.defineProperty(document, "visibilityState", {
      value: defaultDocumentVisibilityState,
      writable: true,
    });
    Object.defineProperty(document, "activeElement", {
      value: null,
      writable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 1080,
      writable: true,
    });
    Object.defineProperty(window, "top", {
      value: window,
      writable: true,
    });
  });

  afterEach(() => {
    // Disconnect observers and detach listeners so JSDOM can tear down cleanly
    // between tests. This cascades to autofillOverlayContentService.destroy(),
    // which matters for the window-message tests: each test's setup adds a window
    // "message" listener, and leaked listeners re-process and mutate the shared
    // subFrameData of later tests.
    autofillInit?.destroy();
    jest.clearAllMocks();
    // Tests that opt into fake timers leak the configuration across cases;
    // reset so subsequent tests' microtask-based mocks (e.g. the
    // IntersectionObserver mock in test.setup.ts) work as expected.
    jest.useRealTimers();
  });

  afterAll(() => {
    mockQuerySelectorAll.mockRestore();
  });

  describe("startMonitoring", () => {
    let setupGlobalEventListenersSpy: jest.SpyInstance;

    beforeEach(() => {
      jest.spyOn(document, "addEventListener");
      jest.spyOn(window, "addEventListener");
      setupGlobalEventListenersSpy = jest.spyOn(
        autofillOverlayContentService as any,
        "setupGlobalEventListeners",
      );
    });

    it("sets up a DOMContentLoaded event listener that triggers setting up the mutation observers", () => {
      Object.defineProperty(document, "readyState", {
        value: "loading",
        writable: true,
      });

      autofillOverlayContentService.startMonitoring();

      expect(document.addEventListener).toHaveBeenCalledWith(
        "DOMContentLoaded",
        setupGlobalEventListenersSpy,
      );
      expect(setupGlobalEventListenersSpy).not.toHaveBeenCalled();
    });

    it("sets up a visibility change listener for the DOM", () => {
      const handleVisibilityChangeEventSpy = jest.spyOn(
        autofillOverlayContentService as any,
        "handleVisibilityChangeEvent",
      );

      autofillOverlayContentService.startMonitoring();

      expect(document.addEventListener).toHaveBeenCalledWith(
        "visibilitychange",
        handleVisibilityChangeEventSpy,
      );
    });

    it("sets up a focus out listener for the window", () => {
      const handleWindowFocusOutEventSpy = jest.spyOn(
        autofillOverlayContentService as any,
        "handleWindowFocusOutEvent",
      );

      autofillOverlayContentService.startMonitoring();

      expect(window.addEventListener).toHaveBeenCalledWith(
        "focusout",
        handleWindowFocusOutEventSpy,
      );
    });

    it("is idempotent across repeated calls", () => {
      const sendExtensionMessageSpyForStart = jest.spyOn(
        autofillOverlayContentService as any,
        "sendExtensionMessage",
      );

      autofillOverlayContentService.startMonitoring();
      autofillOverlayContentService.startMonitoring();

      const cardsVisibilityCalls = sendExtensionMessageSpyForStart.mock.calls.filter(
        ([command]) => command === "getInlineMenuCardsVisibility",
      );
      expect(cardsVisibilityCalls).toHaveLength(1);
    });
  });

  describe("setupInlineMenu", () => {
    let autofillFieldElement: ElementWithOpId<FormFieldElement>;
    let autofillFieldData: AutofillField;
    let pageDetailsMock: AutofillPageDetails;

    beforeEach(() => {
      autofillInit.startMonitoring();
      document.body.innerHTML = `
      <form id="validFormId">
        <input type="text" id="username-field" placeholder="username" />
        <input type="password" id="password-field" placeholder="password" />
      </form>
      `;

      autofillFieldElement = document.getElementById(
        "username-field",
      ) as ElementWithOpId<FormFieldElement>;
      autofillFieldElement.opid = "op-1";
      jest.spyOn(autofillFieldElement, "addEventListener");
      jest.spyOn(autofillFieldElement, "removeEventListener");
      autofillFieldData = createAutofillFieldMock({
        opid: "username-field",
        form: "validFormId",
        placeholder: "username",
        elementNumber: 1,
      });
      const passwordFieldData = createAutofillFieldMock({
        opid: "password-field",
        form: "validFormId",
        elementNumber: 2,
        autoCompleteType: "current-password",
        type: "password",
      });
      pageDetailsMock = mock<AutofillPageDetails>({
        forms: { validFormId: mock<AutofillForm>() },
        fields: [autofillFieldData, passwordFieldData],
      });
    });

    describe("skips setup for ignored form fields", () => {
      beforeEach(() => {
        autofillFieldData = mock<AutofillField>({
          type: "text",
          htmlName: "username",
          htmlID: "username",
          placeholder: "username",
          targeted: false,
        });
      });

      it("ignores fields that are part of the ExcludedInlineMenuTypes", () => {
        AutoFillConstants.ExcludedInlineMenuTypes.forEach(async (excludedType) => {
          autofillFieldData.type = excludedType;

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          expect(autofillFieldElement.addEventListener).not.toHaveBeenCalled();
        });
      });

      it("ignores fields that do not appear as a login or card field", async () => {
        autofillFieldData.htmlName = "another-type-of-field";
        autofillFieldData.htmlID = "another-type-of-field";
        autofillFieldData.placeholder = "another-type-of-field";

        await autofillOverlayContentService.setupOverlayListeners(
          autofillFieldElement,
          autofillFieldData,
          pageDetailsMock,
        );

        expect(autofillFieldElement.addEventListener).not.toHaveBeenCalled();
      });
    });

    it("skips setup on fields that have been previously set up", async () => {
      autofillOverlayContentService["formFieldElements"].set(
        autofillFieldElement,
        autofillFieldData,
      );

      await autofillOverlayContentService.setupOverlayListeners(
        autofillFieldElement,
        autofillFieldData,
        pageDetailsMock,
      );

      expect(autofillFieldElement.addEventListener).not.toHaveBeenCalled();
    });

    describe("sets up form field element listeners", () => {
      it("removes all cached event listeners from the form field element", async () => {
        jest.spyOn(autofillFieldElement, "removeEventListener");
        const inputHandler = jest.fn();
        const clickHandler = jest.fn();
        const focusHandler = jest.fn();
        autofillOverlayContentService["eventHandlersMemo"] = {
          "op-1-username-field-input-handler": inputHandler,
          "op-1-username-field-click-handler": clickHandler,
          "op-1-username-field-focus-handler": focusHandler,
        };

        await autofillOverlayContentService.setupOverlayListeners(
          autofillFieldElement,
          autofillFieldData,
          pageDetailsMock,
        );

        expect(autofillFieldElement.removeEventListener).toHaveBeenNthCalledWith(
          1,
          "focus",
          expect.any(Function),
        );
        expect(autofillFieldElement.removeEventListener).toHaveBeenNthCalledWith(
          2,
          "input",
          expect.any(Function),
        );
        expect(autofillFieldElement.removeEventListener).toHaveBeenNthCalledWith(
          3,
          "input",
          inputHandler,
        );
        expect(autofillFieldElement.removeEventListener).toHaveBeenNthCalledWith(
          4,
          "click",
          clickHandler,
        );
        expect(autofillFieldElement.removeEventListener).toHaveBeenNthCalledWith(
          5,
          "focus",
          focusHandler,
        );
      });

      describe("form field blur event listener", () => {
        beforeEach(async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
        });

        it("sends a message to the background to update the isFieldCurrentlyFocused value to `false`", async () => {
          autofillFieldElement.dispatchEvent(new Event("blur"));

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("updateIsFieldCurrentlyFocused", {
            isFieldCurrentlyFocused: false,
          });
        });

        it("sends a message to the background to check if the overlay is focused", () => {
          autofillFieldElement.dispatchEvent(new Event("blur"));

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("checkAutofillInlineMenuFocused");
        });
      });

      describe("form field keyup event listener", () => {
        beforeEach(async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          jest.spyOn(globalThis.customElements, "define").mockImplementation();
          // Mock EventSecurity to allow synthetic events in tests
          jest.spyOn(EventSecurity, "isEventTrusted").mockReturnValue(true);
        });

        it("closes the autofill inline menu when the `Escape` key is pressed", () => {
          autofillFieldElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Escape" }));

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("repositions the overlay when autofill is not currently filling and the `Enter` key is pressed", async () => {
          const handleOverlayRepositionEventSpy = jest.spyOn(
            autofillOverlayContentService as any,
            "handleOverlayRepositionEvent",
          );
          jest
            .spyOn(autofillOverlayContentService as any, "isFieldCurrentlyFilling")
            .mockResolvedValue(false);

          autofillFieldElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));
          await flushPromises();

          expect(handleOverlayRepositionEventSpy).toHaveBeenCalled();
        });

        it("does not reposition the overlay when autofill is currently filling and the `Enter` key is pressed", async () => {
          const handleOverlayRepositionEventSpy = jest.spyOn(
            autofillOverlayContentService as any,
            "handleOverlayRepositionEvent",
          );
          jest
            .spyOn(autofillOverlayContentService as any, "isFieldCurrentlyFilling")
            .mockResolvedValue(true);

          autofillFieldElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));
          await flushPromises();

          expect(handleOverlayRepositionEventSpy).not.toHaveBeenCalled();
        });

        it("opens the overlay list and focuses it after a delay if it is not visible when the `ArrowDown` key is pressed", async () => {
          jest.useFakeTimers();
          autofillOverlayContentService["mostRecentlyFocusedField"] = autofillFieldElement;
          jest
            .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
            .mockResolvedValue(false);

          autofillFieldElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("openAutofillInlineMenu", {
            isOpeningFullInlineMenu: true,
          });
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("focusAutofillInlineMenuList");

          jest.advanceTimersByTime(150);

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("focusAutofillInlineMenuList");
        });

        it("focuses the overlay list when the `ArrowDown` key is pressed", async () => {
          jest
            .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
            .mockResolvedValue(true);

          autofillFieldElement.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowDown" }));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("focusAutofillInlineMenuList");
        });
      });

      describe("form field input change event listener", () => {
        beforeEach(() => {
          jest.spyOn(globalThis.customElements, "define").mockImplementation();
        });

        it("ignores span elements that trigger the listener", async () => {
          const spanAutofillFieldElement = document.createElement(
            "span",
          ) as ElementWithOpId<HTMLSpanElement>;
          jest.spyOn(autofillOverlayContentService as any, "storeModifiedFormElement");

          await autofillOverlayContentService.setupOverlayListeners(
            spanAutofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          spanAutofillFieldElement.dispatchEvent(new Event("input"));

          expect(autofillOverlayContentService["storeModifiedFormElement"]).not.toHaveBeenCalled();
        });

        it("skips storing the element if it is not present in the set of qualified autofill fields", () => {
          const randomElement = document.createElement(
            "input",
          ) as ElementWithOpId<FillableFormFieldElement>;
          jest.spyOn(autofillOverlayContentService as any, "qualifyUserFilledField");

          autofillOverlayContentService["storeModifiedFormElement"](randomElement);

          expect(autofillOverlayContentService["qualifyUserFilledField"]).not.toHaveBeenCalled();
        });

        it("sets the field as the most recently focused form field element", async () => {
          autofillOverlayContentService["mostRecentlyFocusedField"] =
            mock<ElementWithOpId<FormFieldElement>>();

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(autofillOverlayContentService["mostRecentlyFocusedField"]).toEqual(
            autofillFieldElement,
          );
        });

        it("stores the field as a user filled field if the form field data indicates that it is for a username", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("input"));

          expect(autofillOverlayContentService["userFilledFields"].username).toEqual(
            autofillFieldElement,
          );
        });

        it("stores the field as a user filled field if the form field is of type password", async () => {
          const passwordFieldElement = document.getElementById(
            "password-field",
          ) as ElementWithOpId<FormFieldElement>;

          const passwordFieldData = createAutofillFieldMock({
            opid: "password-field",
            form: "validFormId",
            elementNumber: 2,
            type: "password",
          });

          await autofillOverlayContentService.setupOverlayListeners(
            passwordFieldElement,
            passwordFieldData,
            pageDetailsMock,
          );
          passwordFieldElement.dispatchEvent(new Event("input"));
          expect(autofillOverlayContentService["userFilledFields"].password).toEqual(
            passwordFieldElement,
          );
        });

        it("Closes the inline menu list and does not re-open the inline menu if the field has a value", async () => {
          (autofillFieldElement as HTMLInputElement).value = "test";

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            overlayElement: AutofillOverlayElement.List,
            forceCloseInlineMenu: true,
          });
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("openAutofillInlineMenu");
        });

        it("sends the username field value and keeps the inline menu list open when filtering is enabled", async () => {
          autofillOverlayContentService["inlineMenuFilteringIsEnabled"] = true;
          (autofillFieldElement as HTMLInputElement).value = "test";

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("updateFocusedFieldValue", {
            focusedFieldValue: "test",
          });
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "closeAutofillInlineMenu",
            expect.anything(),
          );
        });

        it("sends an empty value when the username field is cleared so the filter is removed", async () => {
          autofillOverlayContentService["inlineMenuFilteringIsEnabled"] = true;
          (autofillFieldElement as HTMLInputElement).value = "";

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("updateFocusedFieldValue", {
            focusedFieldValue: "",
          });
        });

        it("does not send the field value for an untrusted input event when filtering is enabled", async () => {
          autofillOverlayContentService["inlineMenuFilteringIsEnabled"] = true;
          (autofillFieldElement as HTMLInputElement).value = "test";

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          jest.mocked(EventSecurity.isEventTrusted).mockReturnValue(false);
          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "updateFocusedFieldValue",
            expect.anything(),
          );
          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            overlayElement: AutofillOverlayElement.List,
            forceCloseInlineMenu: true,
          });
        });

        it("does not include the field value in the focused field data", async () => {
          autofillOverlayContentService["inlineMenuFilteringIsEnabled"] = true;
          (autofillFieldElement as HTMLInputElement).value = "test";

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(autofillOverlayContentService["focusedFieldData"]).not.toHaveProperty(
            "focusedFieldValue",
          );
        });

        it("does not send the field value when filtering is disabled", async () => {
          (autofillFieldElement as HTMLInputElement).value = "test";

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "updateFocusedFieldValue",
            expect.anything(),
          );
        });

        it("does not send the value of a password field when filtering is enabled", async () => {
          autofillOverlayContentService["inlineMenuFilteringIsEnabled"] = true;
          const passwordFieldElement = document.getElementById(
            "password-field",
          ) as ElementWithOpId<FillableFormFieldElement>;
          passwordFieldElement.value = "secret";
          const passwordFieldData = createAutofillFieldMock({
            opid: "password-field",
            form: "validFormId",
            elementNumber: 2,
            type: "password",
          });

          await autofillOverlayContentService.setupOverlayListeners(
            passwordFieldElement,
            passwordFieldData,
            pageDetailsMock,
          );
          passwordFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "updateFocusedFieldValue",
            expect.anything(),
          );
          expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
            "closeAutofillInlineMenu",
            expect.anything(),
          );
        });

        it("opens the inline menu if the field does not have a value", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("openAutofillInlineMenu");
        });

        describe("input changes on a field filled by a card cipher", () => {
          let inputFieldElement: ElementWithOpId<FillableFormFieldElement>;
          let inputFieldData: AutofillField;
          let selectFieldElement: ElementWithOpId<FillableFormFieldElement>;
          let selectFieldData: AutofillField;

          beforeEach(() => {
            inputFieldElement = document.createElement(
              "input",
            ) as ElementWithOpId<FillableFormFieldElement>;
            inputFieldData = createAutofillFieldMock({
              opid: "input-field",
              form: "validFormId",
              elementNumber: 3,
              autoCompleteType: "cc-number",
              type: "text",
              inlineMenuFillType: CipherType.Card,
              viewable: true,
            });
            selectFieldElement = document.createElement(
              "select",
            ) as ElementWithOpId<FillableFormFieldElement>;
            selectFieldData = createAutofillFieldMock({
              opid: "select-field",
              form: "validFormId",
              elementNumber: 4,
              autoCompleteType: "cc-type",
              type: "select",
              inlineMenuFillType: CipherType.Card,
              viewable: true,
            });
            pageDetailsMock.fields = [inputFieldData, selectFieldData];
          });

          it("only stores the element if the form field is a select element", async () => {
            jest.spyOn(autofillOverlayContentService as any, "storeModifiedFormElement");

            await autofillOverlayContentService.setupOverlayListeners(
              selectFieldElement,
              selectFieldData,
              pageDetailsMock,
            );

            selectFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["storeModifiedFormElement"]).toHaveBeenCalledWith(
              selectFieldElement,
            );
            expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
              "openAutofillInlineMenu",
              expect.any(Object),
            );
          });

          it("stores cardholder name fields", async () => {
            inputFieldData.autoCompleteType = "cc-name";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].cardholderName).toEqual(
              inputFieldElement,
            );
          });

          it("stores card number fields", async () => {
            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].cardNumber).toEqual(
              inputFieldElement,
            );
          });

          it("stores card expiration month fields", async () => {
            inputFieldData.autoCompleteType = "cc-exp-month";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].cardExpirationMonth).toEqual(
              inputFieldElement,
            );
          });

          it("stores card expiration year fields", async () => {
            inputFieldData.autoCompleteType = "cc-exp-year";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].cardExpirationYear).toEqual(
              inputFieldElement,
            );
          });

          it("stores card expiration date fields", async () => {
            inputFieldData.autoCompleteType = "cc-exp";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].cardExpirationDate).toEqual(
              inputFieldElement,
            );
          });

          it("stores card cvv fields", async () => {
            inputFieldData.autoCompleteType = "cc-csc";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].cardCvv).toEqual(
              inputFieldElement,
            );
          });
        });

        describe("input changes on a field filled by a identity cipher", () => {
          let inputFieldElement: ElementWithOpId<FillableFormFieldElement>;
          let inputFieldData: AutofillField;

          beforeEach(() => {
            inputFieldElement = document.createElement(
              "input",
            ) as ElementWithOpId<FillableFormFieldElement>;
            inputFieldData = createAutofillFieldMock({
              opid: "input-field",
              form: "validFormId",
              elementNumber: 3,
              autoCompleteType: "given-name",
              type: "text",
              inlineMenuFillType: CipherType.Identity,
              viewable: true,
            });
            pageDetailsMock.fields = [inputFieldData];
          });

          it("stores identity title fields", async () => {
            inputFieldData.autoCompleteType = "honorific-prefix";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityTitle).toEqual(
              inputFieldElement,
            );
          });

          it("stores first name fields", async () => {
            inputFieldData.autoCompleteType = "given-name";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityFirstName).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity middle name fields", async () => {
            inputFieldData.autoCompleteType = "additional-name";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityMiddleName).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity last name fields", async () => {
            inputFieldData.autoCompleteType = "family-name";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityLastName).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity full name fields", async () => {
            inputFieldData.autoCompleteType = "name";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityFullName).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity address1 fields", async () => {
            inputFieldData.autoCompleteType = "address-line1";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityAddress1).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity address2 fields", async () => {
            inputFieldData.autoCompleteType = "address-line2";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityAddress2).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity address3 fields", async () => {
            inputFieldData.autoCompleteType = "address-line3";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityAddress3).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity city fields", async () => {
            inputFieldData.autoCompleteType = "address-level2";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityCity).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity state fields", async () => {
            inputFieldData.autoCompleteType = "address-level1";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityState).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity postal code fields", async () => {
            inputFieldData.autoCompleteType = "postal-code";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityPostalCode).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity country fields", async () => {
            inputFieldData.autoCompleteType = "country-name";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityCountry).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity company fields", async () => {
            inputFieldData.autoCompleteType = "organization";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityCompany).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity phone fields", async () => {
            inputFieldData.autoCompleteType = "tel";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityPhone).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity email fields", async () => {
            jest
              .spyOn(inlineMenuFieldQualificationService, "isFieldForLoginForm")
              .mockReturnValue(false);
            inputFieldData.autoCompleteType = "email";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityEmail).toEqual(
              inputFieldElement,
            );
            expect(autofillOverlayContentService["userFilledFields"].username).toEqual(
              inputFieldElement,
            );
          });

          it("stores identity username fields", async () => {
            jest
              .spyOn(inlineMenuFieldQualificationService, "isFieldForLoginForm")
              .mockReturnValue(false);
            inputFieldData.autoCompleteType = "username";

            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].identityUsername).toEqual(
              inputFieldElement,
            );
            expect(autofillOverlayContentService["userFilledFields"].username).toEqual(
              inputFieldElement,
            );
          });
        });

        describe("input changes on a field for an account creation form", () => {
          const inputFieldData = createAutofillFieldMock({
            form: "validFormId",
            autoCompleteType: "username",
            type: "text",
          });
          const passwordFieldData = createAutofillFieldMock({
            type: "password",
            autoCompleteType: "new-password",
            form: "validFormId",
            placeholder: "new password",
          });
          const confirmPasswordFieldData = createAutofillFieldMock({
            type: "password",
            autoCompleteType: "new-password",
            form: "validFormId",
            placeholder: "confirm password",
          });

          beforeEach(() => {
            jest
              .spyOn(inlineMenuFieldQualificationService, "isFieldForLoginForm")
              .mockReturnValue(false);
          });

          it("stores fields account username fields", async () => {
            const inputFieldElement = document.createElement(
              "input",
            ) as ElementWithOpId<FillableFormFieldElement>;

            pageDetailsMock.fields = [inputFieldData, passwordFieldData, confirmPasswordFieldData];
            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              inputFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].username).toEqual(
              inputFieldElement,
            );
          });

          it("stores new password fields", async () => {
            const inputFieldElement = document.createElement(
              "input",
            ) as ElementWithOpId<FillableFormFieldElement>;

            pageDetailsMock.fields = [inputFieldData, passwordFieldData, confirmPasswordFieldData];
            await autofillOverlayContentService.setupOverlayListeners(
              inputFieldElement,
              passwordFieldData,
              pageDetailsMock,
            );

            inputFieldElement.dispatchEvent(new Event("input"));

            expect(autofillOverlayContentService["userFilledFields"].newPassword).toEqual(
              inputFieldElement,
            );
          });
        });
      });

      describe("form field click event listener", () => {
        beforeEach(async () => {
          jest
            .spyOn(autofillOverlayContentService as any, "triggerFormFieldFocusedAction")
            .mockImplementation();
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
        });

        it("triggers the field focused handler if the overlay is not visible", async () => {
          autofillFieldElement.dispatchEvent(new Event("click"));
          await flushPromises();

          expect(autofillOverlayContentService["triggerFormFieldFocusedAction"]).toHaveBeenCalled();
        });

        it("skips triggering the field focused handler if the overlay list is visible", () => {
          // Mock resolved value from `isInlineMenuButtonVisible` message
          sendExtensionMessageSpy.mockResolvedValueOnce(true);

          autofillFieldElement.dispatchEvent(new Event("click"));

          expect(
            autofillOverlayContentService["triggerFormFieldFocusedAction"],
          ).not.toHaveBeenCalled();
        });

        it("skips triggering the field focused handler if the overlay button is visible", () => {
          // Mock resolved value from `isInlineMenuButtonVisible` message
          sendExtensionMessageSpy.mockResolvedValueOnce(true);

          autofillFieldElement.dispatchEvent(new Event("click"));

          expect(
            autofillOverlayContentService["triggerFormFieldFocusedAction"],
          ).not.toHaveBeenCalled();
        });
      });

      describe("form field focus event listener", () => {
        let updateMostRecentlyFocusedFieldSpy: jest.SpyInstance;
        let isFieldCurrentlyFillingSpy: jest.SpyInstance;

        beforeEach(() => {
          jest.spyOn(globalThis.customElements, "define").mockImplementation();
          updateMostRecentlyFocusedFieldSpy = jest.spyOn(
            autofillOverlayContentService as any,
            "updateMostRecentlyFocusedField",
          );
          isFieldCurrentlyFillingSpy = jest
            .spyOn(autofillOverlayContentService as any, "isFieldCurrentlyFilling")
            .mockResolvedValue(false);
        });

        it("skips triggering the handler logic if autofill is currently filling", async () => {
          isFieldCurrentlyFillingSpy.mockResolvedValue(true);
          autofillOverlayContentService["mostRecentlyFocusedField"] = autofillFieldElement;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(updateMostRecentlyFocusedFieldSpy).not.toHaveBeenCalled();
        });

        it("triggers a re-collection of page details when the field is focused if a dom change has occurred", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillOverlayContentService.pageDetailsUpdateRequired = true;

          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("bgCollectPageDetails", {
            sender: "autofillOverlayContentService",
          });
        });

        it("closes the inline menu if the focused element is a select element", async () => {
          const selectFieldElement = document.createElement(
            "select",
          ) as ElementWithOpId<HTMLSelectElement>;
          autofillFieldData.type = "select";
          autofillFieldData.autoCompleteType = "cc-type";
          await autofillOverlayContentService.setupOverlayListeners(
            selectFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          selectFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
            forceCloseInlineMenu: true,
          });
        });

        it("updates the most recently focused field", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(updateMostRecentlyFocusedFieldSpy).toHaveBeenCalledWith(autofillFieldElement);
          expect(autofillOverlayContentService["mostRecentlyFocusedField"]).toEqual(
            autofillFieldElement,
          );
        });

        it("opens the autofill inline menu ", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("openAutofillInlineMenu");
        });

        it("does not open the autofill inline menu for readonly fields", async () => {
          const input = autofillFieldElement as HTMLInputElement;
          input.readOnly = true;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("openAutofillInlineMenu");
        });

        it("skips setup when focusing a readonly field", async () => {
          const input = autofillFieldElement as HTMLInputElement;
          input.readOnly = true;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("openAutofillInlineMenu");
          expect(autofillFieldElement.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
        });
      });

      describe("hidden form field focus event", () => {
        it("updates hidden field readonly from readonly or aria-readonly instead of disabled", async () => {
          autofillFieldData.viewable = false;
          autofillFieldData.readonly = false;
          autofillFieldData.disabled = false;
          const input = autofillFieldElement as HTMLInputElement;
          input.readOnly = true;
          input.disabled = false;
          input.setAttribute("aria-readonly", "true");
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();
          expect(autofillFieldData.readonly).toBe(true);
          expect(autofillFieldData.disabled).toBe(false);
        });

        it("skips setup when hidden field is readonly on fallback", async () => {
          autofillFieldData.viewable = false;
          const input = autofillFieldElement as HTMLInputElement;
          input.readOnly = true;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("openAutofillInlineMenu");
          expect(autofillFieldElement.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
        });

        it("sets up the inline menu listeners if the autofill field data is in the cache", async () => {
          autofillFieldData.viewable = false;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          autofillFieldElement.dispatchEvent(new Event("focus"));
          await flushPromises();

          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.BLUR,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.INPUT,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.CLICK,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(autofillFieldElement.removeEventListener).toHaveBeenCalled();
        });

        it("skips setting up the inline menu listeners if the autofill field data is not in the cache", async () => {
          autofillFieldData.viewable = false;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          autofillOverlayContentService["hiddenFormFieldElements"].delete(autofillFieldElement);

          autofillFieldElement.dispatchEvent(new Event("focus"));

          expect(autofillFieldElement.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.BLUR,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.CLICK,
            expect.any(Function),
          );
          expect(autofillFieldElement.removeEventListener).toHaveBeenCalled();
        });
      });

      describe("hidden form field input event", () => {
        it("sets up the inline menu listeners if the autofill field data is in the cache", async () => {
          autofillFieldData.viewable = false;
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );

          autofillFieldElement.dispatchEvent(new Event("input"));
          await flushPromises();

          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.BLUR,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.INPUT,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.CLICK,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(autofillFieldElement.removeEventListener).toHaveBeenCalled();
        });
      });

      describe("setting up the form field listeners on card fields", () => {
        const inputCardFieldData = createAutofillFieldMock({
          opid: "card-field",
          form: "validFormId",
          elementNumber: 3,
          autoCompleteType: "cc-number",
          type: "text",
        });
        const selectCardFieldData = createAutofillFieldMock({
          opid: "card-field",
          form: "validFormId",
          elementNumber: 3,
          autoCompleteType: "cc-type",
          type: "select-one",
        });

        beforeEach(() => {
          pageDetailsMock.fields = [inputCardFieldData, selectCardFieldData];
        });

        it("sets up the input card field listeners", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            inputCardFieldData,
            pageDetailsMock,
          );
          await flushPromises();

          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.BLUR,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.INPUT,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.CLICK,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(autofillFieldElement.removeEventListener).toHaveBeenCalled();
        });

        it("sets up the input and focus listeners on a select card field", async () => {
          const selectCardFieldElement = document.createElement(
            "select",
          ) as ElementWithOpId<HTMLSelectElement>;
          selectCardFieldElement.opid = "op-2";
          jest.spyOn(selectCardFieldElement, "addEventListener");

          await autofillOverlayContentService.setupOverlayListeners(
            selectCardFieldElement,
            selectCardFieldData,
            pageDetailsMock,
          );

          expect(selectCardFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(selectCardFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.INPUT,
            expect.any(Function),
          );
          expect(selectCardFieldElement.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
        });
      });

      describe("setting up the form field listeners on account creation fields", () => {
        const inputAccountFieldData = createAutofillFieldMock({
          opid: "create-account-field",
          form: "validFormId",
          elementNumber: 3,
          autoCompleteType: "username",
          placeholder: "new username",
          type: "email",
          viewable: true,
        });
        const newPasswordFieldData = createAutofillFieldMock({
          opid: "create-account-password-field",
          form: "validFormId",
          elementNumber: 4,
          autoCompleteType: "new-password",
          placeholder: "new password",
          type: "password",
          viewable: true,
        });

        beforeEach(() => {
          pageDetailsMock.fields = [inputAccountFieldData, newPasswordFieldData];
          jest
            .spyOn(inlineMenuFieldQualificationService, "isFieldForLoginForm")
            .mockReturnValue(false);
        });

        it("sets up the field listeners on a username account creation field", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            inputAccountFieldData,
            pageDetailsMock,
          );
          await flushPromises();

          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.BLUR,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.KEYUP,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.INPUT,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.CLICK,
            expect.any(Function),
          );
          expect(autofillFieldElement.addEventListener).toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(autofillFieldElement.removeEventListener).toHaveBeenCalled();
          expect(inputAccountFieldData.inlineMenuFillType).toEqual(
            InlineMenuFillTypes.AccountCreationUsername,
          );
        });

        it("sets up field a current password field within an update password form", async () => {
          const currentPasswordFieldData = createAutofillFieldMock({
            opid: "current-password-field",
            form: "validFormId",
            elementNumber: 5,
            autoCompleteType: "current-password",
            placeholder: "current password",
            type: "password",
            viewable: true,
          });
          const confirmNewPasswordFieldData = createAutofillFieldMock({
            opid: "confirm-new-password-field",
            form: "validFormId",
            elementNumber: 6,
            autoCompleteType: "new-password",
            placeholder: "confirm new password",
            type: "password",
            viewable: true,
          });
          pageDetailsMock.fields = [
            currentPasswordFieldData,
            newPasswordFieldData,
            confirmNewPasswordFieldData,
          ];

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            currentPasswordFieldData,
            pageDetailsMock,
          );
          await flushPromises();

          expect(currentPasswordFieldData.inlineMenuFillType).toEqual(
            InlineMenuFillTypes.CurrentPasswordUpdate,
          );
        });
      });
    });

    describe("setTargetedFieldFillType", () => {
      const setFillType = (overrides: Partial<AutofillField>) => {
        const field = createAutofillFieldMock({ targeted: true, ...overrides });
        autofillOverlayContentService["setTargetedFieldFillType"](field);
        return field.inlineMenuFillType;
      };

      it("resolves an account-login form's email field to a Login fill type (not Identity)", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.email,
            formCategory: FormPurposeCategories.AccountLogin,
          }),
        ).toEqual(CipherType.Login);
      });

      it("resolves an account-login form's phone field to a Login fill type (not Identity)", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.phone,
            formCategory: FormPurposeCategories.AccountLogin,
          }),
        ).toEqual(CipherType.Login);
      });

      it("resolves an account-login form's password field to a Login fill type (not password generation)", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.password,
            formCategory: FormPurposeCategories.AccountLogin,
          }),
        ).toEqual(CipherType.Login);
      });

      it("resolves a payment-card form's cardholderName field to a Card fill type", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.cardholderName,
            formCategory: FormPurposeCategories.PaymentCard,
          }),
        ).toEqual(CipherType.Card);
      });

      it("resolves identity and address form fields to an Identity fill type", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.firstName,
            formCategory: FormPurposeCategories.Identity,
          }),
        ).toEqual(CipherType.Identity);
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.postalCode,
            formCategory: FormPurposeCategories.Address,
          }),
        ).toEqual(CipherType.Identity);
      });

      it("routes a username field on an identity form to Identity via category (overriding the login qualifier inference)", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.username,
            formCategory: FormPurposeCategories.Identity,
          }),
        ).toEqual(CipherType.Identity);
      });

      it("falls back to qualifier inference when the category is not a single-cipher-type category", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.email,
            formCategory: FormPurposeCategories.AccountCreation,
          }),
        ).toEqual(CipherType.Identity);
      });

      it("falls back to qualifier inference when no category is present (e.g. iframe-routed targeted field)", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.email,
            formCategory: undefined,
          }),
        ).toEqual(CipherType.Identity);
      });

      it("keeps newPassword mapped to password generation regardless of category", () => {
        expect(
          setFillType({
            fieldQualifier: AutofillTargetingRuleTypes.newPassword,
            formCategory: FormPurposeCategories.AccountLogin,
          }),
        ).toEqual(InlineMenuFillTypes.PasswordGeneration);
      });
    });

    describe("storeQualifiedUserFilledField login-identifier capture", () => {
      const captureUsernameFor = (qualifier: string) => {
        autofillOverlayContentService["userFilledFields"] = {};
        const element = document.createElement(
          "input",
        ) as ElementWithOpId<FillableFormFieldElement>;
        const field = createAutofillFieldMock({ fieldQualifier: qualifier });
        autofillOverlayContentService["storeQualifiedUserFilledField"](element, field);
        return autofillOverlayContentService["userFilledFields"].username;
      };

      it("captures a targeted email field as the login username", () => {
        expect(captureUsernameFor(AutofillTargetingRuleTypes.email)).toBeInstanceOf(
          HTMLInputElement,
        );
      });

      it("captures a targeted phone field as the login username", () => {
        expect(captureUsernameFor(AutofillTargetingRuleTypes.phone)).toBeInstanceOf(
          HTMLInputElement,
        );
      });

      it("captures a heuristic identity phone field as the login username", () => {
        expect(captureUsernameFor(AutofillFieldQualifier.identityPhone)).toBeInstanceOf(
          HTMLInputElement,
        );
      });

      it("does not capture an unrelated field (e.g. postal code) as the login username", () => {
        expect(captureUsernameFor(AutofillTargetingRuleTypes.postalCode)).toBeUndefined();
      });
    });

    describe("sets up form submission event listeners", () => {
      describe("listeners set up on a fields with a form", () => {
        let form: HTMLFormElement;

        beforeEach(() => {
          form = document.getElementById("validFormId") as HTMLFormElement;
        });

        it("sends a `formFieldSubmitted` message to the background on submission of the form", async () => {
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          form.dispatchEvent(new Event("submit"));

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("formFieldSubmitted", {
            uri: globalThis.document.URL,
            username: "",
            password: "",
            newPassword: "",
          });
        });

        describe("triggering submission through interaction of a generic input element", () => {
          let genericSubmitElement: HTMLInputElement;

          beforeEach(() => {
            genericSubmitElement = document.createElement("input");
            genericSubmitElement.type = "submit";
            genericSubmitElement.value = "Login In";
            form.appendChild(genericSubmitElement);
          });

          it("ignores keyup events triggered on a generic input element if the key is not `Enter` or `Space`", async () => {
            await autofillOverlayContentService.setupOverlayListeners(
              autofillFieldElement,
              autofillFieldData,
              pageDetailsMock,
            );
            genericSubmitElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Tab" }));

            expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
              "formFieldSubmitted",
              expect.any(Object),
            );
          });

          it("sends a `formFieldSubmitted` message to the background on interaction of a generic input element", async () => {
            domElementVisibilityService.isElementViewable = jest.fn().mockReturnValue(true);
            await autofillOverlayContentService.setupOverlayListeners(
              autofillFieldElement,
              autofillFieldData,
              pageDetailsMock,
            );
            await flushPromises();
            genericSubmitElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));

            expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
              "formFieldSubmitted",
              expect.any(Object),
            );
          });
        });

        describe("triggering submission trough interaction of a button element", () => {
          let buttonElement: HTMLButtonElement;

          beforeEach(() => {
            buttonElement = document.createElement("button");
            buttonElement.textContent = "Login In";
            buttonElement.type = "button";
            form.appendChild(buttonElement);
          });

          it("sends a `formFieldSubmitted` message to the background on interaction of a button element", async () => {
            domElementVisibilityService.isElementViewable = jest.fn().mockReturnValue(true);
            await autofillOverlayContentService.setupOverlayListeners(
              autofillFieldElement,
              autofillFieldData,
              pageDetailsMock,
            );
            await flushPromises();
            buttonElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));

            expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
              "formFieldSubmitted",
              expect.any(Object),
            );
          });
        });

        describe("triggering submission through interaction of an anchor element", () => {
          let anchorElement: HTMLAnchorElement;

          beforeEach(() => {
            anchorElement = document.createElement("a");
            anchorElement.textContent = "Login In";
            form.appendChild(anchorElement);
          });

          it("sends a `formFieldSubmitted` message to the background on interaction of an anchor element", async () => {
            domElementVisibilityService.isElementViewable = jest.fn().mockReturnValue(true);
            await autofillOverlayContentService.setupOverlayListeners(
              autofillFieldElement,
              autofillFieldData,
              pageDetailsMock,
            );
            await flushPromises();
            anchorElement.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));

            expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
              "formFieldSubmitted",
              expect.any(Object),
            );
          });
        });
      });

      describe("listeners set up on a fields without a form", () => {
        let autofillFieldElement: ElementWithOpId<FormFieldElement>;
        let autofillFieldData: AutofillField;
        let pageDetailsMock: AutofillPageDetails;

        beforeEach(() => {
          document.body.innerHTML = `
          <div id="form-div">
            <div>
              <input type="password" id="password-field-1" placeholder="new password" />
            </div>
            <div>
              <input type="password" id="password-field-2" placeholder="confirm new password" />
            </div>
            <button id="button-el">Change Password</button>
          </div>
          `;

          autofillFieldElement = document.getElementById(
            "password-field-1",
          ) as ElementWithOpId<FormFieldElement>;
          autofillFieldElement.opid = "op-1";
          jest.spyOn(autofillFieldElement, "addEventListener");
          jest.spyOn(autofillFieldElement, "removeEventListener");
          autofillFieldData = createAutofillFieldMock({
            opid: "new-password-field",
            placeholder: "new password",
            autoCompleteType: "new-password",
            elementNumber: 1,
            form: "",
          });
          const passwordFieldData = createAutofillFieldMock({
            opid: "confirm-new-password-field",
            elementNumber: 2,
            autoCompleteType: "new-password",
            type: "password",
            form: "",
          });
          pageDetailsMock = mock<AutofillPageDetails>({
            forms: {},
            fields: [autofillFieldData, passwordFieldData],
          });
        });

        it("skips triggering submission if a button is not found", async () => {
          const submitButton = document.querySelector("button");
          submitButton?.remove();

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          submitButton?.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));

          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "formFieldSubmitted",
            expect.any(Object),
          );
        });

        it("triggers submission through interaction of a submit button", async () => {
          domElementVisibilityService.isElementViewable = jest.fn().mockReturnValue(true);
          const submitButton = document.querySelector("button");
          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          await flushPromises();
          submitButton?.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
            "formFieldSubmitted",
            expect.any(Object),
          );
        });

        it("captures submit buttons when the field is structured within a shadow DOM", async () => {
          domElementVisibilityService.isElementViewable = jest.fn().mockReturnValue(true);
          document.body.innerHTML = `<div id="form-div">
            <div id="shadow-root"></div>
            <button id="button-el">Change Password</button>
          </div>`;
          const shadowRoot = document.getElementById("shadow-root")!.attachShadow({ mode: "open" });
          shadowRoot.innerHTML = `
            <input type="password" id="password-field-1" placeholder="new password" />
          `;
          autofillFieldElement = shadowRoot.getElementById(
            "password-field-1",
          ) as ElementWithOpId<FormFieldElement>;
          autofillFieldElement.opid = "op-1";
          autofillFieldData = createAutofillFieldMock({
            opid: "new-password-field",
            placeholder: "new password",
            autoCompleteType: "new-password",
            elementNumber: 1,
            form: "",
          });
          pageDetailsMock = mock<AutofillPageDetails>({
            forms: {},
            fields: [autofillFieldData],
          });
          const buttonElement = document.getElementById("button-el");

          await autofillOverlayContentService.setupOverlayListeners(
            autofillFieldElement,
            autofillFieldData,
            pageDetailsMock,
          );
          await flushPromises();
          buttonElement?.dispatchEvent(new KeyboardEvent("keyup", { code: "Enter" }));

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
            "formFieldSubmitted",
            expect.any(Object),
          );
        });
      });
    });

    it("skips triggering the form field focused handler if the document is not focused", async () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(false);
      const documentRoot = autofillFieldElement.getRootNode() as Document;
      Object.defineProperty(documentRoot, "activeElement", {
        value: autofillFieldElement,
        writable: true,
      });

      await autofillOverlayContentService.setupOverlayListeners(
        autofillFieldElement,
        autofillFieldData,
        pageDetailsMock,
      );

      expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("openAutofillInlineMenu");
    });

    it("triggers the form field focused handler if the current active element in the document is the passed form field", async () => {
      jest.spyOn(globalThis.document, "hasFocus").mockReturnValue(true);
      const documentRoot = autofillFieldElement.getRootNode() as Document;
      Object.defineProperty(documentRoot, "activeElement", {
        value: autofillFieldElement,
        writable: true,
      });

      await autofillOverlayContentService.setupOverlayListeners(
        autofillFieldElement,
        autofillFieldData,
        pageDetailsMock,
      );

      expect(sendExtensionMessageSpy).toHaveBeenCalledWith("openAutofillInlineMenu");
      expect(autofillOverlayContentService["mostRecentlyFocusedField"]).toEqual(
        autofillFieldElement,
      );
    });

    it("stamps the TOTP sub-type marker on a targeted oneTimeCode field", async () => {
      // Without this marker the inline menu background wiring never activates its
      // TOTP flow for targeted one time code fields, so the menu either fails to
      // offer the saved cipher or offers it and does not fill.
      const targetedOtpField = createAutofillFieldMock({
        opid: "targeted_field_0_oneTimeCode_0",
        fieldQualifier: "oneTimeCode",
        formCategory: "account-login",
        targeted: true,
        viewable: true,
      });

      await autofillOverlayContentService.setupOverlayListeners(
        autofillFieldElement,
        targetedOtpField,
        pageDetailsMock,
      );

      expect(targetedOtpField.accountCreationFieldType).toBe("totp");
    });
  });

  describe("refreshMenuLayerPosition", () => {
    it("calls refreshTopLayerPosition on the inline menu content service", () => {
      autofillOverlayContentService.refreshMenuLayerPosition();

      expect(inlineMenuContentService.refreshTopLayerPosition).toHaveBeenCalled();
    });

    it("does not throw if inline menu content service is not available", () => {
      const serviceWithoutInlineMenu = new AutofillOverlayContentService(
        domQueryService,
        domElementVisibilityService,
        inlineMenuFieldQualificationService,
      );

      expect(() => serviceWithoutInlineMenu.refreshMenuLayerPosition()).not.toThrow();
    });
  });

  describe("isElementInlineMenu", () => {
    it("delegates to the inline menu content service", () => {
      const element = document.createElement("div");
      inlineMenuContentService.isElementInlineMenu.mockReturnValue(true);

      const result = autofillOverlayContentService.isElementInlineMenu(element);

      expect(result).toBe(true);
      expect(inlineMenuContentService.isElementInlineMenu).toHaveBeenCalledWith(element);
    });

    it("returns false when the inline menu content service reports a non-match", () => {
      const element = document.createElement("div");
      inlineMenuContentService.isElementInlineMenu.mockReturnValue(false);

      expect(autofillOverlayContentService.isElementInlineMenu(element)).toBe(false);
    });

    it("returns false if inline menu content service is not available", () => {
      const serviceWithoutInlineMenu = new AutofillOverlayContentService(
        domQueryService,
        domElementVisibilityService,
        inlineMenuFieldQualificationService,
      );

      expect(serviceWithoutInlineMenu.isElementInlineMenu(document.createElement("div"))).toBe(
        false,
      );
    });
  });

  describe("getUnownedTopLayerItems", () => {
    it("returns unowned top layer items from the inline menu content service", () => {
      const mockElements = Array.from(document.querySelectorAll("div"));
      inlineMenuContentService.getUnownedTopLayerItems.mockReturnValue(mockElements);

      const result = autofillOverlayContentService.getUnownedTopLayerItems(true);

      expect(result).toEqual(mockElements);
      expect(inlineMenuContentService.getUnownedTopLayerItems).toHaveBeenCalledWith(true);
    });

    it("returns undefined if inline menu content service is not available", () => {
      const serviceWithoutInlineMenu = new AutofillOverlayContentService(
        domQueryService,
        domElementVisibilityService,
        inlineMenuFieldQualificationService,
      );

      const result = serviceWithoutInlineMenu.getUnownedTopLayerItems();

      expect(result).toBeUndefined();
    });
  });

  describe("clearUserFilledFields", () => {
    it("deletes all user filled fields", () => {
      const mockElement1 = document.createElement("input") as FillableFormFieldElement;
      const mockElement2 = document.createElement("input") as FillableFormFieldElement;
      autofillOverlayContentService["userFilledFields"] = {
        username: mockElement1,
        password: mockElement2,
      };

      autofillOverlayContentService.clearUserFilledFields();

      expect(autofillOverlayContentService["userFilledFields"]).toEqual({});
    });

    it("does not throw when userFilledFields is null such as after destroy)", () => {
      autofillOverlayContentService["userFilledFields"] = null;

      expect(() => autofillOverlayContentService.clearUserFilledFields()).not.toThrow();
      expect(autofillOverlayContentService["userFilledFields"]).toBeNull();
    });
  });

  describe("handleOverlayRepositionEvent", () => {
    beforeEach(() => {
      autofillInit.startMonitoring();
    });

    const repositionEvents = [EVENTS.SCROLL, EVENTS.RESIZE];
    repositionEvents.forEach((repositionEvent) => {
      it(`sends a message trigger overlay reposition message to the background when a ${repositionEvent} event occurs`, async () => {
        Object.defineProperty(globalThis, "scrollY", {
          value: 10,
          writable: true,
        });
        sendExtensionMessageSpy.mockResolvedValueOnce(true);
        globalThis.dispatchEvent(new Event(repositionEvent));
        await flushPromises();

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("triggerAutofillOverlayReposition");
      });
    });
  });

  describe("handleVisibilityChangeEvent", () => {
    beforeEach(() => {
      autofillOverlayContentService["mostRecentlyFocusedField"] =
        mock<ElementWithOpId<FormFieldElement>>();
    });

    it("skips removing the overlay if the document is visible", () => {
      autofillOverlayContentService["handleVisibilityChangeEvent"]();

      expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith("closeAutofillInlineMenu", {
        forceCloseInlineMenu: true,
      });
    });

    it("removes the overlay if the document is not visible", () => {
      Object.defineProperty(document, "visibilityState", {
        value: "hidden",
        writable: true,
      });

      autofillOverlayContentService["handleVisibilityChangeEvent"]();

      expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
        forceCloseInlineMenu: true,
      });
    });
  });

  describe("extension onMessage handlers", () => {
    beforeEach(() => {
      autofillInit.startMonitoring();
      // startMonitoring triggers `getInlineMenuCardsVisibility` /
      // `getInlineMenuIdentitiesVisibility` sends; clear them so the
      // per-handler assertions reflect only message-driven calls.
      sendExtensionMessageSpy.mockClear();
    });

    describe("generatedPasswordModifyLogin", () => {
      it("relays a message regarding password generation to store modified login data", async () => {
        const formFieldData: ModifyLoginCipherFormData = {
          newPassword: "newPassword",
          password: "password",
          uri: "http://localhost/",
          username: "username",
        };

        jest
          .spyOn(autofillOverlayContentService as any, "getFormFieldData")
          .mockResolvedValue(formFieldData);

        sendMockExtensionMessage({
          command: "generatedPasswordModifyLogin",
        });
        await flushPromises();

        const resolvedValue = await sendExtensionMessageSpy.mock.calls[0][1];
        expect(resolvedValue).toEqual(formFieldData);
      });
    });

    describe("addNewVaultItemFromOverlay message handler", () => {
      it("skips sending the message if the overlay list is not visible", async () => {
        jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(false);

        sendMockExtensionMessage({ command: "addNewVaultItemFromOverlay" });
        await flushPromises();

        expect(sendExtensionMessageSpy).not.toHaveBeenCalled();
      });

      it("sends a message that facilitates adding a new vault item with empty fields", async () => {
        jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(true);

        sendMockExtensionMessage({
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.Login,
        });
        await flushPromises();

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("autofillOverlayAddNewVaultItem", {
          addNewCipherType: CipherType.Login,
          login: {
            username: "",
            password: "",
            uri: "http://localhost/",
            hostname: "localhost",
          },
        });
      });

      it("sends a message that facilitates adding a new vault item with data from user filled fields", async () => {
        document.body.innerHTML = `
      <form id="validFormId">
        <input type="text" id="username-field" placeholder="username" />
        <input type="password" id="password-field" placeholder="password" />
      </form>
      `;
        const usernameField = document.getElementById(
          "username-field",
        ) as ElementWithOpId<HTMLInputElement>;
        const passwordField = document.getElementById(
          "password-field",
        ) as ElementWithOpId<HTMLInputElement>;
        usernameField.value = "test-username";
        passwordField.value = "test-password";
        jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(true);
        autofillOverlayContentService["userFilledFields"] = {
          username: usernameField,
          password: passwordField,
        };

        sendMockExtensionMessage({
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.Login,
        });
        await flushPromises();

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("autofillOverlayAddNewVaultItem", {
          addNewCipherType: CipherType.Login,
          login: {
            username: "test-username",
            password: "test-password",
            uri: "http://localhost/",
            hostname: "localhost",
          },
        });
      });

      it("sends a message that facilitates adding a card cipher vault item", async () => {
        jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(true);

        sendMockExtensionMessage({
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.Card,
        });
        await flushPromises();

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("autofillOverlayAddNewVaultItem", {
          addNewCipherType: CipherType.Card,
          card: {
            cardholderName: "",
            cvv: "",
            expirationDate: "",
            expirationMonth: "",
            expirationYear: "",
            number: "",
          },
        });
      });

      it("sends a message that facilitates adding an identity cipher vault item", async () => {
        jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(true);

        sendMockExtensionMessage({
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.Identity,
        });
        await flushPromises();

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("autofillOverlayAddNewVaultItem", {
          addNewCipherType: CipherType.Identity,
          identity: {
            address1: "",
            address2: "",
            address3: "",
            city: "",
            company: "",
            country: "",
            email: "",
            firstName: "",
            fullName: "",
            lastName: "",
            middleName: "",
            phone: "",
            postalCode: "",
            state: "",
            title: "",
            username: "",
          },
        });
      });

      it("sends a message that facilitates adding an SSH key cipher vault item without captured page data", async () => {
        jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(true);

        sendMockExtensionMessage({
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.SshKey,
        });
        await flushPromises();

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("autofillOverlayAddNewVaultItem", {
          addNewCipherType: CipherType.SshKey,
        });
      });
    });

    describe("unsetMostRecentlyFocusedField message handler", () => {
      it("will reset the mostRecentlyFocusedField value to a null value", () => {
        autofillOverlayContentService["mostRecentlyFocusedField"] =
          mock<ElementWithOpId<FormFieldElement>>();

        sendMockExtensionMessage({
          command: "unsetMostRecentlyFocusedField",
        });

        expect(autofillOverlayContentService["mostRecentlyFocusedField"]).toBeNull();
      });
    });

    describe("checkIsMostRecentlyFocusedFieldWithinViewport message handler", () => {
      it("updates the bounding rects of the most recently focused field and returns whether the field is within the viewport", async () => {
        autofillOverlayContentService["mostRecentlyFocusedField"] =
          mock<ElementWithOpId<FormFieldElement>>();
        const updateMostRecentlyFocusedFieldSpy = jest
          .spyOn(autofillOverlayContentService as any, "updateMostRecentlyFocusedField")
          .mockImplementation(() => {
            autofillOverlayContentService["focusedFieldData"] = {
              focusedFieldStyles: { paddingRight: "10", paddingLeft: "10" },
              focusedFieldRects: { width: 10, height: 10, top: 10, left: 10 },
              inlineMenuFillType: CipherType.Login,
            };
          });

        sendMockExtensionMessage(
          {
            command: "checkIsMostRecentlyFocusedFieldWithinViewport",
          },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(updateMostRecentlyFocusedFieldSpy).toHaveBeenCalled();
        expect(sendResponseSpy).toHaveBeenCalledWith(true);
      });
    });

    describe("focusMostRecentlyFocusedField message handler", () => {
      it("focuses the most recently focused field", async () => {
        autofillOverlayContentService["mostRecentlyFocusedField"] =
          mock<ElementWithOpId<FormFieldElement>>();

        sendMockExtensionMessage({
          command: "focusMostRecentlyFocusedField",
        });
        await flushPromises();

        expect(autofillOverlayContentService["mostRecentlyFocusedField"].focus).toHaveBeenCalled();
      });
    });

    describe("messages that trigger a blur of the most recently focused field", () => {
      const messages = [
        "blurMostRecentlyFocusedField",
        "bgUnlockPopoutOpened",
        "bgVaultItemRepromptPopoutOpened",
      ];

      messages.forEach((message, index) => {
        const isClosingInlineMenu = index >= 1;
        it(`will blur the most recently focused field${isClosingInlineMenu ? " and close the inline menu" : ""} when a ${message} message is received`, () => {
          autofillOverlayContentService["mostRecentlyFocusedField"] =
            mock<ElementWithOpId<FormFieldElement>>();

          sendMockExtensionMessage({ command: message });

          expect(autofillOverlayContentService["mostRecentlyFocusedField"].blur).toHaveBeenCalled();

          if (isClosingInlineMenu) {
            expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu", {
              forceCloseInlineMenu: true,
            });
          }
        });
      });
    });

    describe("redirectAutofillInlineMenuFocusOut message handler", () => {
      let autofillFieldElement: ElementWithOpId<FormFieldElement>;
      let autofillFieldFocusSpy: jest.SpyInstance;
      let findTabsSpy: jest.SpyInstance;
      let previousFocusableElement: HTMLElement;
      let nextFocusableElement: HTMLElement;
      let isInlineMenuListVisibleSpy: jest.SpyInstance;

      beforeEach(() => {
        document.body.innerHTML = `
      <div class="previous-focusable-element" tabindex="0"></div>
      <form id="validFormId">
        <input type="text" id="username-field" placeholder="username" />
        <input type="password" id="password-field" placeholder="password" />
      </form>
      <div class="next-focusable-element" tabindex="0"></div>
      `;
        autofillFieldElement = document.getElementById(
          "username-field",
        ) as ElementWithOpId<FormFieldElement>;
        autofillFieldElement.opid = "op-1";
        previousFocusableElement = document.querySelector(
          ".previous-focusable-element",
        ) as HTMLElement;
        nextFocusableElement = document.querySelector(".next-focusable-element") as HTMLElement;
        autofillFieldFocusSpy = jest.spyOn(autofillFieldElement, "focus");
        findTabsSpy = jest.spyOn(autofillOverlayContentService as any, "findTabs");
        isInlineMenuListVisibleSpy = jest
          .spyOn(autofillOverlayContentService as any, "isInlineMenuListVisible")
          .mockResolvedValue(true);
        autofillOverlayContentService["mostRecentlyFocusedField"] = autofillFieldElement;
        autofillOverlayContentService["focusableElements"] = [
          previousFocusableElement,
          autofillFieldElement,
          nextFocusableElement,
        ];
      });

      it("skips focusing an element if the overlay is not visible", async () => {
        isInlineMenuListVisibleSpy.mockResolvedValue(false);

        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Next },
        });

        expect(findTabsSpy).not.toHaveBeenCalled();
      });

      it("skips focusing an element if no recently focused field exists", async () => {
        (autofillOverlayContentService as any)["mostRecentlyFocusedField"] = null;

        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Next },
        });

        expect(findTabsSpy).not.toHaveBeenCalled();
      });

      it("focuses the most recently focused field if the focus direction is `Current`", async () => {
        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Current },
        });
        await flushPromises();

        expect(findTabsSpy).not.toHaveBeenCalled();
        expect(autofillFieldFocusSpy).toHaveBeenCalled();
      });

      it("removes the overlay if the focus direction is `Current`", async () => {
        jest.useFakeTimers();
        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Current },
        });
        await flushPromises();
        jest.advanceTimersByTime(150);

        expect(sendExtensionMessageSpy).toHaveBeenCalledWith("closeAutofillInlineMenu");
      });

      it("finds all focusable tabs if the focusable elements array is not populated", async () => {
        autofillOverlayContentService["focusableElements"] = [];
        findTabsSpy.mockReturnValue([
          previousFocusableElement,
          autofillFieldElement,
          nextFocusableElement,
        ]);

        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Next },
        });
        await flushPromises();

        expect(findTabsSpy).toHaveBeenCalledWith(globalThis.document.body, { getShadowRoot: true });
      });

      it("focuses the previous focusable element if the focus direction is `Previous`", async () => {
        jest.spyOn(previousFocusableElement, "focus");

        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Previous },
        });
        await flushPromises();

        expect(autofillFieldFocusSpy).not.toHaveBeenCalled();
        expect(previousFocusableElement.focus).toHaveBeenCalled();
      });

      it("focuses the next focusable element if the focus direction is `Next`", async () => {
        jest.spyOn(nextFocusableElement, "focus");

        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Next },
        });
        await flushPromises();

        expect(autofillFieldFocusSpy).not.toHaveBeenCalled();
        expect(nextFocusableElement.focus).toHaveBeenCalled();
      });

      it("focuses the most recently focused input field if no other tabbable elements are found", async () => {
        autofillOverlayContentService["focusableElements"] = [];
        findTabsSpy.mockReturnValue([]);

        sendMockExtensionMessage({
          command: "redirectAutofillInlineMenuFocusOut",
          data: { direction: RedirectFocusDirection.Next },
        });
        await flushPromises();

        expect(autofillFieldFocusSpy).toHaveBeenCalled();
      });
    });

    describe("getSubFrameOffsets message handler", () => {
      const iframeSource = "https://example.com/";
      const originalLocation = globalThis.location;

      beforeEach(() => {
        globalThis.location = originalLocation;
        document.body.innerHTML = `<iframe id="subframe" src="${iframeSource}"></iframe>`;
      });

      it("returns null if the sub frame URL cannot be parsed correctly", async () => {
        globalThis.location = { href: "invalid-base" } as Location;
        sendMockExtensionMessage(
          {
            command: "getSubFrameOffsets",
            subFrameUrl: iframeSource,
          },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith(null);
      });

      it("calculates the sub frame's offsets if a single frame with the referenced url exists", async () => {
        const iframe = document.querySelector("iframe") as HTMLIFrameElement;
        jest
          .spyOn(iframe, "getBoundingClientRect")
          .mockReturnValue(mockRect({ left: 0, top: 0, width: 1, height: 1 }));
        sendMockExtensionMessage(
          {
            command: "getSubFrameOffsets",
            subFrameUrl: iframeSource,
          },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith({
          frameId: undefined,
          left: 2,
          top: 2,
          url: iframeSource,
        });
      });

      it("returns null if a matching iframe is not found", async () => {
        document.body.innerHTML = "<iframe src='https://some-other-source.com/'></iframe>";
        sendMockExtensionMessage(
          {
            command: "getSubFrameOffsets",
            subFrameUrl: iframeSource,
          },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith(null);
      });

      it("returns null if two or more iframes are found with the same src", async () => {
        document.body.innerHTML = `
        <iframe src="${iframeSource}"></iframe>
        <iframe src="${iframeSource}"></iframe>
        `;

        sendMockExtensionMessage(
          {
            command: "getSubFrameOffsets",
            subFrameUrl: iframeSource,
          },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith(null);
      });
    });

    describe("getSubFrameOffsetsFromWindowMessage", () => {
      it("sends a message to the parent to calculate the sub frame positioning without leaking the frame url", () => {
        jest.spyOn(globalThis.parent, "postMessage").mockImplementation();
        const subFrameId = 10;

        sendMockExtensionMessage({
          command: "getSubFrameOffsetsFromWindowMessage",
          subFrameId,
        });

        expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
          {
            command: "calculateSubFramePositioning",
            subFrameData: {
              frameId: subFrameId,
              left: 0,
              top: 0,
              parentFrameIds: [0],
              subFrameDepth: 0,
            },
          },
          "*",
        );
        expect(globalThis.parent.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({
            subFrameData: expect.objectContaining({ url: expect.anything() }),
          }),
          expect.anything(),
        );
      });

      describe("calculateSubFramePositioning", () => {
        beforeEach(() => {
          autofillOverlayContentService.startMonitoring();
          // Stub the relay so a forwarded message is recorded but not actually
          // re-dispatched; calling through would cascade window messages into
          // sibling tests via the shared (mutated) subFrameData object.
          jest.spyOn(globalThis.parent, "postMessage").mockImplementation();
          document.body.innerHTML = ``;
        });

        it("destroys the inline menu listeners on the origin frame if the depth exceeds the threshold", async () => {
          document.body.innerHTML = `<iframe id="subframe" src="https://example.com/"></iframe>`;
          const iframe = document.querySelector("iframe") as HTMLIFrameElement;
          const subFrameData = {
            frameId: 10,
            left: 0,
            top: 0,
            parentFrameIds: [1, 2, 3],
            subFrameDepth: MAX_SUB_FRAME_DEPTH,
          };
          sendExtensionMessageSpy.mockResolvedValue(4);

          postWindowMessage(
            { command: "calculateSubFramePositioning", subFrameData },
            "*",
            iframe.contentWindow as any,
          );
          await flushPromises();

          expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
        });

        it("calculates the sub frame offset for the current frame and sends those values to the parent if not in the top frame", async () => {
          Object.defineProperty(window, "top", {
            value: null,
            writable: true,
          });
          document.body.innerHTML = `<iframe id="subframe" src="https://example.com/"></iframe>`;
          const iframe = document.querySelector("iframe") as HTMLIFrameElement;
          jest
            .spyOn(iframe, "getBoundingClientRect")
            .mockReturnValue(mockRect({ width: 1, height: 1, left: 2, top: 2 }));
          const subFrameData = {
            frameId: 10,
            left: 0,
            top: 0,
            parentFrameIds: [1, 2, 3],
            subFrameDepth: 0,
          };

          postWindowMessage(
            { command: "calculateSubFramePositioning", subFrameData },
            "*",
            iframe.contentWindow as any,
          );
          await flushPromises();

          expect(globalThis.parent.postMessage).toHaveBeenCalledWith(
            {
              command: "calculateSubFramePositioning",
              subFrameData: {
                frameId: 10,
                left: expect.any(Number),
                parentFrameIds: [1, 2, 3],
                top: expect.any(Number),
                subFrameDepth: expect.any(Number),
              },
            },
            "*",
          );
        });

        it("drops an incoming message that carries a url instead of relaying it", async () => {
          Object.defineProperty(window, "top", {
            value: null,
            writable: true,
          });
          document.body.innerHTML = `<iframe id="subframe" src="https://example.com/"></iframe>`;
          const iframe = document.querySelector("iframe") as HTMLIFrameElement;
          jest
            .spyOn(iframe, "getBoundingClientRect")
            .mockReturnValue(mockRect({ width: 1, height: 1, left: 2, top: 2 }));
          // A stale (pre-fix) or hostile descendant frame includes its url in the message.
          const subFrameData = {
            url: "https://example.com/secret?token=should-not-leak",
            frameId: 10,
            left: 0,
            top: 0,
            parentFrameIds: [1, 2, 3],
            subFrameDepth: 0,
          };

          postWindowMessage(
            { command: "calculateSubFramePositioning", subFrameData },
            "*",
            iframe.contentWindow as any,
          );
          await flushPromises();

          expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "updateSubFrameData",
            expect.anything(),
          );
        });

        it("drops an incoming message whose subFrameData fails the type guard", async () => {
          // window.top is null and the iframe has a non-zero rect, so a message
          // that passed the guard would be relayed; only the guard stops this one.
          Object.defineProperty(window, "top", { value: null, writable: true });
          document.body.innerHTML = `<iframe id="subframe" src="https://example.com/"></iframe>`;
          const iframe = document.querySelector("iframe") as HTMLIFrameElement;
          jest
            .spyOn(iframe, "getBoundingClientRect")
            .mockReturnValue(mockRect({ width: 1, height: 1, left: 2, top: 2 }));
          // Missing the required top/left/subFrameDepth numbers.
          const subFrameData = { frameId: 10 };

          postWindowMessage(
            { command: "calculateSubFramePositioning", subFrameData },
            "*",
            iframe.contentWindow as any,
          );
          await flushPromises();

          expect(globalThis.parent.postMessage).not.toHaveBeenCalled();
          expect(sendExtensionMessageSpy).not.toHaveBeenCalledWith(
            "updateSubFrameData",
            expect.anything(),
          );
        });

        it("adds the iframe offset to the running position and posts the result to the background", async () => {
          document.body.innerHTML = `<iframe id="subframe" src="https://example.com/"></iframe>`;
          const iframe = document.querySelector("iframe") as HTMLIFrameElement;
          // Distinct, non-zero left/top so the assertion catches an axis swap and
          // proves the offset is accumulated onto the incoming values (not assigned).
          jest
            .spyOn(iframe, "getBoundingClientRect")
            .mockReturnValue(mockRect({ width: 1, height: 1, left: 5, top: 7 }));
          // Zero padding/border so the offset is exactly the iframe's rect position.
          jest
            .spyOn(globalThis, "getComputedStyle")
            .mockReturnValue({ getPropertyValue: () => "0" } as unknown as CSSStyleDeclaration);
          // getCurrentTabFrameId resolves to the parent frame id appended to the chain.
          sendExtensionMessageSpy.mockResolvedValue(4);
          const subFrameData = {
            frameId: 10,
            left: 20,
            top: 10,
            parentFrameIds: [1, 2, 3],
            subFrameDepth: 0,
          };

          postWindowMessage(
            { command: "calculateSubFramePositioning", subFrameData },
            "*",
            iframe.contentWindow as any,
          );
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("updateSubFrameData", {
            subFrameData: {
              frameId: 10,
              left: 25, // 20 + iframe left 5
              top: 17, // 10 + iframe top 7
              parentFrameIds: [1, 2, 3, 4],
              subFrameDepth: 1,
            },
          });
        });

        it("re-dispatches each relayed message back through the handler until the max depth is reached", async () => {
          // This frame is not the top frame, so each hop relays to the parent.
          Object.defineProperty(window, "top", { value: null, writable: true });
          // Re-dispatch the relayed message back into the window so the handler
          // genuinely re-processes it (exercising the cascade), rather than the
          // no-op stub which would swallow the relay after a single call. (jsdom's
          // real postMessage delivery is not driven by a single flushPromises.)
          const postMessageSpy = jest
            .spyOn(globalThis.parent, "postMessage")
            .mockImplementation((message: any) => {
              globalThis.dispatchEvent(new MessageEvent("message", { data: message }));
            });
          document.body.innerHTML = `<iframe id="subframe" src="https://example.com/"></iframe>`;
          const iframe = document.querySelector("iframe") as HTMLIFrameElement;
          jest
            .spyOn(iframe, "getBoundingClientRect")
            .mockReturnValue(mockRect({ width: 1, height: 1, left: 2, top: 2 }));
          const subFrameData = {
            frameId: 10,
            left: 0,
            top: 0,
            parentFrameIds: [1, 2, 3],
            subFrameDepth: 0,
          };

          postWindowMessage(
            { command: "calculateSubFramePositioning", subFrameData },
            "*",
            iframe.contentWindow as any,
          );
          await flushPromises();

          // The relay was re-dispatched and re-handled on each hop, incrementing the
          // shared depth until the guard tore the listeners down at the top frame.
          expect(postMessageSpy.mock.calls.length).toBeGreaterThan(1);
          expect(subFrameData.subFrameDepth).toBeGreaterThanOrEqual(MAX_SUB_FRAME_DEPTH);
          expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
            "destroyAutofillInlineMenuListeners",
            expect.anything(),
          );
        });
      });
    });

    describe("calculateSubFrameOffsets", () => {
      it("returns null when iframe has zero width and height", () => {
        const iframe = document.querySelector("iframe") as HTMLIFrameElement;

        jest
          .spyOn(iframe, "getBoundingClientRect")
          .mockReturnValue(mockRect({ left: 0, top: 0, width: 0, height: 0 }));

        const result = autofillOverlayContentService["calculateSubFrameOffsets"](
          iframe,
          "https://example.com/",
          10,
        );

        expect(result).toBeNull();
      });

      it("returns null when iframe is not connected to the document", () => {
        const iframe = document.createElement("iframe") as HTMLIFrameElement;

        jest
          .spyOn(iframe, "getBoundingClientRect")
          .mockReturnValue(mockRect({ width: 100, height: 50, left: 10, top: 20 }));

        const result = autofillOverlayContentService["calculateSubFrameOffsets"](
          iframe,
          "https://example.com/",
          10,
        );
        expect(result).toBeNull();
      });
    });

    describe("checkMostRecentlyFocusedFieldHasValue message handler", () => {
      it("returns true if the most recently focused field has a truthy value", async () => {
        autofillOverlayContentService["mostRecentlyFocusedField"] = mock<
          ElementWithOpId<FormFieldElement>
        >({ value: "test" });

        sendMockExtensionMessage(
          {
            command: "checkMostRecentlyFocusedFieldHasValue",
          },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith(true);
      });
    });

    describe("setupRebuildSubFrameOffsetsListeners message handler", () => {
      let autofillFieldElement: ElementWithOpId<FormFieldElement>;

      beforeEach(() => {
        Object.defineProperty(window, "top", {
          value: null,
          writable: true,
        });
        jest.spyOn(globalThis, "addEventListener");
        jest.spyOn(globalThis.document.body, "addEventListener");
        document.body.innerHTML = `
      <form id="validFormId">
        <input type="text" id="username-field" placeholder="username" />
        <input type="password" id="password-field" placeholder="password" />
      </form>
      `;
        autofillFieldElement = document.getElementById(
          "username-field",
        ) as ElementWithOpId<FormFieldElement>;
      });

      describe("skipping the setup of the sub frame listeners", () => {
        it('skips setup when the window is the "top" frame', async () => {
          Object.defineProperty(window, "top", {
            value: window,
            writable: true,
          });

          sendMockExtensionMessage({ command: "setupRebuildSubFrameOffsetsListeners" });
          await flushPromises();

          expect(globalThis.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(globalThis.document.body.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.MOUSEENTER,
            expect.any(Function),
          );
        });

        it("skips setup when no form fields exist on the current frame", async () => {
          autofillOverlayContentService["formFieldElements"] = new Map();

          sendMockExtensionMessage({ command: "setupRebuildSubFrameOffsetsListeners" });
          await flushPromises();

          expect(globalThis.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.FOCUS,
            expect.any(Function),
          );
          expect(globalThis.document.body.addEventListener).not.toHaveBeenCalledWith(
            EVENTS.MOUSEENTER,
            expect.any(Function),
          );
        });
      });

      it("sets up the sub frame rebuild listeners when the sub frame contains fields", async () => {
        autofillOverlayContentService["formFieldElements"].set(
          autofillFieldElement,
          createAutofillFieldMock(),
        );

        sendMockExtensionMessage({ command: "setupRebuildSubFrameOffsetsListeners" });
        await flushPromises();

        expect(globalThis.addEventListener).toHaveBeenCalledWith(
          EVENTS.FOCUS,
          expect.any(Function),
        );
        expect(globalThis.document.body.addEventListener).toHaveBeenCalledWith(
          EVENTS.MOUSEENTER,
          expect.any(Function),
        );
      });

      describe("triggering the sub frame listener", () => {
        beforeEach(async () => {
          autofillOverlayContentService["formFieldElements"].set(
            autofillFieldElement,
            createAutofillFieldMock(),
          );
          await sendMockExtensionMessage({ command: "setupRebuildSubFrameOffsetsListeners" });
        });

        it("triggers a rebuild of the sub frame listener when a focus event occurs", async () => {
          globalThis.dispatchEvent(new Event(EVENTS.FOCUS));
          await flushPromises();

          expect(sendExtensionMessageSpy).toHaveBeenCalledWith("triggerSubFrameFocusInRebuild");
        });
      });
    });

    describe("destroyAutofillInlineMenuListeners message handler", () => {
      it("destroys the inline menu listeners", () => {
        jest.spyOn(autofillOverlayContentService, "destroy");

        sendMockExtensionMessage({ command: "destroyAutofillInlineMenuListeners" });

        expect(autofillOverlayContentService.destroy).toHaveBeenCalled();
      });
    });

    describe("getInlineMenuFormFieldData message handler", () => {
      it("returns early if a field is currently focused", async () => {
        jest
          .spyOn(autofillOverlayContentService as any, "isFieldCurrentlyFocused")
          .mockReturnValue(true);

        sendMockExtensionMessage(
          { command: "getInlineMenuFormFieldData" },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith(undefined);
      });

      it("returns the form field data for a notification", async () => {
        sendMockExtensionMessage(
          { command: "getInlineMenuFormFieldData" },
          mock<chrome.runtime.MessageSender>(),
          sendResponseSpy,
        );
        await flushPromises();

        expect(sendResponseSpy).toHaveBeenCalledWith({
          uri: globalThis.document.URL,
          username: "",
          password: "",
          newPassword: "",
        });
      });
    });
  });

  describe("offering the saved logins when a login page opens", () => {
    let field: ElementWithOpId<FormFieldElement>;
    const loginField = (extra: Partial<AutofillField> = {}) =>
      ({ inlineMenuFillType: CipherType.Login, ...extra }) as AutofillField;
    const place = (element: Element, rect: Partial<DOMRect>) =>
      jest.spyOn(element, "getBoundingClientRect").mockReturnValue({
        top: 100,
        left: 100,
        bottom: 140,
        right: 400,
        width: 300,
        height: 40,
        ...rect,
      } as DOMRect);
    const offer = (data = loginField()) => {
      autofillOverlayContentService["formFieldElements"].set(field, data);
      return autofillOverlayContentService["offerLoginsOnPageOpen"](field, data);
    };
    const asked = () =>
      sendExtensionMessageSpy.mock.calls.filter(([c]) => c === "shouldOfferLoginsOnPageOpen")
        .length;
    let answer: boolean;

    beforeEach(() => {
      document.body.innerHTML =
        '<input id="search" type="text"><form><input id="u" type="text"><input id="p" type="password"></form>';
      field = document.getElementById("u") as ElementWithOpId<FormFieldElement>;
      place(field, {});
      jest.spyOn(field, "focus");
      answer = true;
      sendExtensionMessageSpy.mockImplementation(async (command: string) =>
        command === "shouldOfferLoginsOnPageOpen" ? answer : undefined,
      );
    });

    it("gives the sign-in field the focus, which opens the list", async () => {
      await offer();

      expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    it("opens under the username even when the password field asks first", async () => {
      const password = document.getElementById("p") as ElementWithOpId<FormFieldElement>;
      place(password, { top: 160, bottom: 200 });
      jest.spyOn(password, "focus");
      autofillOverlayContentService["formFieldElements"].set(password, loginField());
      autofillOverlayContentService["formFieldElements"].set(field, loginField());

      await autofillOverlayContentService["offerLoginsOnPageOpen"](password, loginField());

      expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(password.focus).not.toHaveBeenCalled();
    });

    it("asks once per page", async () => {
      answer = false;
      await offer();
      await offer();

      expect(asked()).toBe(1);
      expect(field.focus).not.toHaveBeenCalled();
    });

    it("leaves the focus alone when the background says no", async () => {
      answer = false;

      await offer();

      expect(field.focus).not.toHaveBeenCalled();
    });

    it("does not offer on a sign-up, verification code or card field", async () => {
      await offer(loginField({ inlineMenuFillType: InlineMenuFillTypes.AccountCreationUsername }));
      await offer(
        loginField({ accountCreationFieldType: InlineMenuAccountCreationFieldType.Totp }),
      );
      await offer(loginField({ inlineMenuFillType: CipherType.Card }));

      expect(asked()).toBe(0);
    });

    it("does not offer under a field that already holds a value", async () => {
      (field as HTMLInputElement).value = "someone";

      await offer();

      expect(asked()).toBe(0);
    });

    it("does not offer under a field that is out of view", async () => {
      place(field, { top: 2000, bottom: 2040 });

      await offer();

      expect(asked()).toBe(0);
    });

    it("does not take the focus from a field the user may be typing into", async () => {
      (document as any).activeElement = document.getElementById("search");

      await offer();

      expect(asked()).toBe(0);
    });

    describe("a form that opens with its username in place", () => {
      let password: ElementWithOpId<FormFieldElement>;
      const offerAtPassword = () => {
        autofillOverlayContentService["formFieldElements"].set(field, loginField());
        autofillOverlayContentService["formFieldElements"].set(password, loginField());
        return autofillOverlayContentService["offerLoginsOnPageOpen"](password, loginField());
      };

      beforeEach(() => {
        (field as HTMLInputElement).value = "someone";
        password = document.getElementById("p") as ElementWithOpId<FormFieldElement>;
        place(password, { top: 160, bottom: 200 });
        jest.spyOn(password, "focus");
      });

      it("opens the list under the empty password field", async () => {
        await offerAtPassword();

        expect(password.focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(field.focus).not.toHaveBeenCalled();
      });

      describe("with the cursor in the username", () => {
        beforeEach(() => {
          jest.useFakeTimers();
          (document as any).activeElement = field;
        });

        afterEach(() => {
          jest.useRealTimers();
        });

        it("moves on to the password field once the username has stayed as it came", async () => {
          const offered = offerAtPassword();
          await jest.advanceTimersByTimeAsync(500);
          expect(password.focus).not.toHaveBeenCalled();
          await jest.advanceTimersByTimeAsync(200);
          await offered;

          expect(password.focus).toHaveBeenCalledWith({ preventScroll: true });
        });

        it("leaves the cursor there when the username changed meanwhile", async () => {
          const offered = offerAtPassword();
          await jest.advanceTimersByTimeAsync(300);
          // Typed before this script could see the keys.
          (field as HTMLInputElement).value = "someone e";
          await jest.advanceTimersByTimeAsync(400);
          await offered;

          expect(password.focus).not.toHaveBeenCalled();
        });

        it("leaves the cursor there when the user pressed a key meanwhile", async () => {
          const offered = offerAtPassword();
          await jest.advanceTimersByTimeAsync(300);
          autofillOverlayContentService["handleDocumentKeydown"](
            new KeyboardEvent("keydown", { key: "Backspace" }),
          );
          await jest.advanceTimersByTimeAsync(400);
          await offered;

          expect(password.focus).not.toHaveBeenCalled();
        });
      });

      it("leaves the cursor where it is once the user has typed", async () => {
        (document as any).activeElement = field;
        autofillOverlayContentService["handleDocumentKeydown"](
          new KeyboardEvent("keydown", { key: "a" }),
        );

        await offerAtPassword();

        expect(asked()).toBe(0);
      });

      it("leaves the cursor in a filled field of another form", async () => {
        const search = document.getElementById("search") as HTMLInputElement;
        search.value = "query";
        (document as any).activeElement = search;

        await offerAtPassword();

        expect(asked()).toBe(0);
      });
    });

    describe("turning the offered logins down", () => {
      const turnedDown = () =>
        sendExtensionMessageSpy.mock.calls.filter(([c]) => c === "loginOfferTurnedDown").length;
      const press = (key: string, init: KeyboardEventInit = {}) =>
        autofillOverlayContentService["handleDocumentKeydown"](
          new KeyboardEvent("keydown", { key, ...init }),
        );

      it.each(["Escape", "a", "Backspace"])("tells the background on %s, once", async (key) => {
        await offer();

        press(key);
        press(key);

        expect(turnedDown()).toBe(1);
      });

      it("tells the background when the user clicks on the page instead", async () => {
        await offer();

        autofillOverlayContentService["handleDocumentClick"](
          Object.defineProperty(new MouseEvent("click"), "target", { value: document.body }),
        );

        expect(turnedDown()).toBe(1);
      });

      it.each(["u", "p", "search"])(
        "does not take a click into a field (#%s) for a no",
        async (id) => {
          await offer();

          autofillOverlayContentService["handleDocumentClick"](
            Object.defineProperty(new MouseEvent("click"), "target", {
              value: document.getElementById(id),
            }),
          );

          expect(turnedDown()).toBe(0);
        },
      );

      it.each([["ArrowDown"], ["Tab"], ["Enter"], ["Shift"]])(
        "does not take %s for a no: it moves through the list or the form",
        async (key) => {
          await offer();

          press(key);

          expect(turnedDown()).toBe(0);
        },
      );

      it("does not take a shortcut such as Ctrl+R for a no", async () => {
        await offer();

        press("r", { ctrlKey: true });

        expect(turnedDown()).toBe(0);
      });

      it("says nothing when no logins were offered", async () => {
        answer = false;
        await offer();

        press("Escape");

        expect(turnedDown()).toBe(0);
      });
    });

    it("does not offer on a page that is not showing", async () => {
      (document as any).visibilityState = "hidden";

      await offer();

      expect(asked()).toBe(0);
    });

    it("stays out of the way when the user started typing while the answer was on its way", async () => {
      sendExtensionMessageSpy.mockImplementation(async (command: string) => {
        if (command === "shouldOfferLoginsOnPageOpen") {
          (document as any).activeElement = document.getElementById("search");
          return true;
        }
      });

      await offer();

      expect(field.focus).not.toHaveBeenCalled();
    });
  });

  describe("a login form that is hidden when the page is read", () => {
    let field: ElementWithOpId<FormFieldElement>;
    let viewable: jest.SpyInstance;
    let setUp: jest.SpyInstance;

    beforeEach(() => {
      document.body.innerHTML = '<section><input id="u" type="text"></section>';
      field = document.getElementById("u") as ElementWithOpId<FormFieldElement>;
      viewable = jest.spyOn(domElementVisibilityService, "isElementViewable");
      setUp = jest
        .spyOn(autofillOverlayContentService as any, "setupOverlayListenersOnQualifiedField")
        .mockResolvedValue(undefined);
      autofillOverlayContentService["hiddenFormFieldElements"].set(field, {
        inlineMenuFillType: CipherType.Login,
        viewable: false,
      } as AutofillField);
    });

    it("is set up as soon as it shows, without waiting for the user to focus it", async () => {
      viewable.mockResolvedValue(true);

      await autofillOverlayContentService["setupRevealedField"](field);

      expect(setUp).toHaveBeenCalledWith(field, expect.objectContaining({ viewable: true }));
      expect(autofillOverlayContentService["hiddenFormFieldElements"].has(field)).toBe(false);
    });

    it("stays as it was while it still fails the visibility check", async () => {
      viewable.mockResolvedValue(false);

      await autofillOverlayContentService["setupRevealedField"](field);

      expect(setUp).not.toHaveBeenCalled();
    });

    it("stays as it was while it is read-only", async () => {
      viewable.mockResolvedValue(true);
      (field as HTMLInputElement).readOnly = true;

      await autofillOverlayContentService["setupRevealedField"](field);

      expect(setUp).not.toHaveBeenCalled();
    });
  });

  describe("passkey sign-in on the page", () => {
    const shown = (element: Element) => {
      jest.spyOn(element, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      jest.spyOn(element, "getBoundingClientRect").mockReturnValue({
        top: 100,
        left: 100,
        bottom: 140,
        right: 400,
        width: 300,
        height: 40,
      } as DOMRect);
    };
    const register = (id: string, data: Partial<AutofillField> = {}) => {
      const element = document.getElementById(id) as ElementWithOpId<FormFieldElement>;
      shown(element);
      autofillOverlayContentService["formFieldElements"].set(element, {
        inlineMenuFillType: CipherType.Login,
        ...data,
      } as AutofillField);
      return element;
    };

    beforeEach(() => {
      document.body.innerHTML =
        '<form><input id="u" type="text"><input id="p" type="password"></form><button id="pk" type="button">Sign in with a passkey</button>';
      shown(document.getElementById("pk")!);
    });

    it("opens the list under the first sign-in field when the page asks for a passkey", async () => {
      const password = register("p");
      const username = register("u");
      jest.spyOn(username, "focus");
      jest.spyOn(password, "focus");

      expect(await autofillOverlayContentService["offerPasskeySignIn"]()).toBe(true);
      expect(username.focus).toHaveBeenCalled();
      expect(password.focus).not.toHaveBeenCalled();
    });

    it("opens under an empty password field when the username is remembered", async () => {
      const username = register("u") as HTMLInputElement;
      username.value = "remembered";
      const password = register("p");
      jest.spyOn(password, "focus");

      expect(await autofillOverlayContentService["offerPasskeySignIn"]()).toBe(true);
      expect(password.focus).toHaveBeenCalled();
    });

    it("uses an empty anchor when the only field is already filled", async () => {
      (register("u") as HTMLInputElement).value = "remembered";
      document.getElementById("pk")!.remove();

      expect(await autofillOverlayContentService["offerPasskeySignIn"]()).toBe(true);
      expect(document.querySelector("input[data-bwignore]")).not.toBeNull();
    });

    it("opens the list directly when that field already has the focus", async () => {
      const username = register("u");
      (document as any).activeElement = username;
      jest.spyOn(document, "hasFocus").mockReturnValue(true);
      const focused = jest
        .spyOn(autofillOverlayContentService as any, "triggerFormFieldFocusedAction")
        .mockResolvedValue(undefined);

      expect(await autofillOverlayContentService["offerPasskeySignIn"]()).toBe(true);
      expect(focused).toHaveBeenCalledWith(username);
    });

    describe("on a page with no sign-in field", () => {
      const anchors = () => document.querySelectorAll<HTMLInputElement>("input[data-bwignore]");

      beforeEach(() => {
        register("u", { inlineMenuFillType: CipherType.Card });
      });

      it("opens the list under the page's passkey button, by a field of its own laid over it", async () => {
        expect(await autofillOverlayContentService["offerPasskeySignIn"]()).toBe(true);

        expect(anchors()).toHaveLength(1);
        const anchor = anchors()[0];
        expect(anchor.style.position).toBe("fixed");
        expect(anchor.style.left).toBe("100px");
        expect(anchor.style.width).toBe("300px");
        expect(anchor.style.opacity).toBe("0");
        expect(anchor.getAttribute("aria-hidden")).toBe("true");
        expect(autofillOverlayContentService["formFieldElements"].has(anchor as any)).toBe(true);
      });

      it("keeps one such field at a time and removes it with the page's monitoring", async () => {
        await autofillOverlayContentService["offerPasskeySignIn"]();
        await autofillOverlayContentService["offerPasskeySignIn"]();
        expect(anchors()).toHaveLength(1);

        autofillOverlayContentService["removePasskeyAnchor"]();

        expect(anchors()).toHaveLength(0);
        expect(autofillOverlayContentService["passkeyAnchor"]).toBeNull();
      });

      it("says no when the page has no passkey button either", async () => {
        document.getElementById("pk")!.remove();

        expect(await autofillOverlayContentService["offerPasskeySignIn"]()).toBe(false);
        expect(anchors()).toHaveLength(0);
      });
    });

    describe("registering a passkey", () => {
      const anchors = () => document.querySelectorAll<HTMLInputElement>("input[data-bwignore]");
      const userClicks = (id: string, at = 0) => {
        jest.spyOn(globalThis.performance, "now").mockReturnValue(at);
        autofillOverlayContentService["handleDocumentClick"]({
          target: document.getElementById(id),
        } as unknown as MouseEvent);
      };

      beforeEach(() => {
        document.body.insertAdjacentHTML("beforeend", '<button id="add">Add a passkey</button>');
        shown(document.getElementById("add")!);
      });

      it("opens the list under the button the user just clicked", () => {
        userClicks("add");
        jest.spyOn(globalThis.performance, "now").mockReturnValue(500);

        expect(autofillOverlayContentService["offerPasskeyRegistration"]()).toBe(true);
        expect(anchors()).toHaveLength(1);
        expect(anchors()[0].style.left).toBe("100px");
      });

      it("says no without a recent click", () => {
        expect(autofillOverlayContentService["offerPasskeyRegistration"]()).toBe(false);

        userClicks("add");
        jest.spyOn(globalThis.performance, "now").mockReturnValue(60_000);
        expect(autofillOverlayContentService["offerPasskeyRegistration"]()).toBe(false);
        expect(anchors()).toHaveLength(0);
      });

      it("says no when the clicked button has left the page", () => {
        userClicks("add");
        document.getElementById("add")!.remove();
        jest.spyOn(globalThis.performance, "now").mockReturnValue(500);

        expect(autofillOverlayContentService["offerPasskeyRegistration"]()).toBe(false);
      });
    });

    it("starts the page's own passkey sign-in for a passkey chosen ahead of it", () => {
      const clicked = jest.fn();
      document.getElementById("pk")!.addEventListener("click", clicked);

      expect(autofillOverlayContentService["startPasskeySignIn"]()).toBe(true);
      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it("says no when the page has no passkey sign-in to start", () => {
      document.getElementById("pk")!.remove();

      expect(autofillOverlayContentService["startPasskeySignIn"]()).toBe(false);
    });

    it("tells the background that a sign-in field's page can start a passkey sign-in", async () => {
      const username = register("u");
      jest
        .spyOn(autofillOverlayContentService as any, "getMostRecentlyFocusedFieldRects")
        .mockResolvedValue({ width: 300, height: 40, top: 100, left: 100 });

      await autofillOverlayContentService["updateMostRecentlyFocusedField"](username);

      expect(sendExtensionMessageSpy).toHaveBeenCalledWith(
        "updateFocusedFieldData",
        expect.objectContaining({
          focusedFieldData: expect.objectContaining({ canStartPasskeySignIn: true }),
        }),
      );
    });
  });

  describe("submitFilledLoginForm", () => {
    const build = (html: string) => {
      document.body.innerHTML = html;
      for (const node of document.body.querySelectorAll("*")) {
        jest.spyOn(node, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      }
      const field = document.getElementById("u") as ElementWithOpId<FormFieldElement>;
      autofillOverlayContentService["mostRecentlyFocusedField"] = field;
      for (const input of document.querySelectorAll("input")) {
        autofillOverlayContentService["formFieldElements"].set(
          input as ElementWithOpId<HTMLInputElement>,
          createAutofillFieldMock({ inlineMenuFillType: CipherType.Login }),
        );
      }
    };
    const clicks = (id: string) => {
      const clicked = jest.fn((e: Event) => e.preventDefault());
      document.getElementById(id)!.addEventListener("click", clicked);
      return clicked;
    };
    const fill = (overrides: Partial<AutofillScript> = {}, fillId = "selection") =>
      autofillInit["fillForm"]({
        command: "fillForm",
        pageDetailsUrl: window.location.href,
        fillId,
        fillScript: {
          ...new AutofillScript(),
          script: [["fill_by_opid", "p", "filled"]],
          ...overrides,
        },
      });
    const submit = (fillId = "selection") =>
      autofillOverlayContentService.messageHandlers.submitFilledLoginForm({
        message: { command: "submitFilledLoginForm", fillId },
      });
    const run = async (overrides?: Partial<AutofillScript>) => {
      const done = Promise.all([fill(overrides), submit()]);
      await jest.advanceTimersByTimeAsync(1000);
      await done;
    };
    const LOGIN_FORM =
      '<form id="f"><input id="u" type="text" value="me"><input id="p" type="password" value="secret"><button id="go" type="submit">Log in</button></form>';

    beforeEach(() => {
      jest.useFakeTimers();
      jest.spyOn(domElementVisibilityService, "isElementViewable").mockResolvedValue(true);
      jest.spyOn(autofillInit as any, "sendExtensionMessage").mockResolvedValue(undefined);
      jest
        .spyOn(autofillInit["collectAutofillContentService"], "getAutofillFieldElementByOpid")
        .mockImplementation((opid) => document.getElementById(opid) as HTMLInputElement);
    });

    it("never clicks a neighboring form's button", async () => {
      build(
        LOGIN_FORM.replace(/<button.*<\/button>/, "") +
          '<form><button id="other" type="submit">Save profile</button></form>',
      );
      const clicked = clicks("other");
      document.querySelector("form").requestSubmit = jest.fn();
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("ignores a cached submit button in a neighboring form for formless inputs", async () => {
      build(
        '<div><input id="u" value="me"><input id="p" type="password"></div><form><button id="other" type="submit">Log in</button></form>',
      );
      const clicked = clicks("other");
      autofillOverlayContentService["fieldsWithSubmitElements"].set(
        document.querySelector("input"),
        document.getElementById("other"),
      );
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("leaves a covered login button to the user", async () => {
      build(LOGIN_FORM);
      jest.spyOn(domElementVisibilityService, "isElementViewable").mockResolvedValue(false);
      const clicked = clicks("go");
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("leaves a password reset form with a generic action to the user", async () => {
      build(
        LOGIN_FORM.replace('<form id="f">', '<form action="/reset-password">').replace(
          "Log in",
          "Continue",
        ),
      );
      const clicked = clicks("go");
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("rejects a button explicitly owned by another form", async () => {
      build(LOGIN_FORM.replace('id="go"', 'id="go" form="other"') + '<form id="other"></form>');
      const clicked = clicks("go");
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it.each([
      '<input type="password" value="new"><input type="password" value="new"><button id="go" type="submit">Change password</button>',
      '<button id="go" type="submit">Change password</button>',
      '<button id="go" type="submit">Create account</button>',
    ])("leaves non-login actions to the user: %s", async (action) => {
      build(LOGIN_FORM.replace(/<button.*<\/button>/, action));
      const clicked = clicks("go");
      const form = document.querySelector("form");
      form.requestSubmit = jest.fn();
      await run();
      expect(clicked).not.toHaveBeenCalled();
      expect(form.requestSubmit).not.toHaveBeenCalled();
    });

    it("does not submit an existing password without a fill", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      const done = submit();
      await jest.advanceTimersByTimeAsync(1000);
      await done;
      expect(clicked).not.toHaveBeenCalled();
    });

    it("discards an in-flight submit when a later fill is cancelled", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      jest.spyOn(globalThis, "confirm").mockReturnValue(false);
      const done = Promise.all([fill(), submit(), fill({ untrustedIframe: true }, "later")]);
      await jest.advanceTimersByTimeAsync(500);
      await done;
      expect(clicked).not.toHaveBeenCalled();
    });

    it("does not submit after an iframe warning is cancelled", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      const confirm = jest.spyOn(globalThis, "confirm").mockReturnValue(false);
      await run({ untrustedIframe: true });
      expect(confirm).toHaveBeenCalled();
      expect(clicked).not.toHaveBeenCalled();
    });

    it.each(["readonly", "disabled", 'autocomplete="new-password"'])(
      "does not submit a %s password",
      async (attribute) => {
        build(LOGIN_FORM.replace('id="p"', `id="p" ${attribute}`));
        const clicked = clicks("go");
        await run();
        expect(clicked).not.toHaveBeenCalled();
      },
    );

    it("does not submit a current-password update even with a login button", async () => {
      build(LOGIN_FORM);
      const field = autofillOverlayContentService["mostRecentlyFocusedField"]!;
      autofillOverlayContentService["formFieldElements"].get(field)!.inlineMenuFillType =
        InlineMenuFillTypes.CurrentPasswordUpdate;
      const clicked = clicks("go");
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("respects a password field classified as an update even from a login username", async () => {
      build(LOGIN_FORM);
      const password = document.getElementById("p") as ElementWithOpId<HTMLInputElement>;
      autofillOverlayContentService["formFieldElements"].get(password)!.inlineMenuFillType =
        InlineMenuFillTypes.CurrentPasswordUpdate;
      const clicked = clicks("go");
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("does not submit an existing password after only writing the username", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      await run({ script: [["fill_by_opid", "u", "changed"]] });
      expect(clicked).not.toHaveBeenCalled();
    });

    it("does not submit if the password was written in a different form", async () => {
      build(
        LOGIN_FORM.replace('id="p"', 'id="old"') + '<form><input id="p" type="password"></form>',
      );
      const clicked = clicks("go");
      await run();
      expect(clicked).not.toHaveBeenCalled();
    });

    it("rejects a stale request and submits a matching fill only once", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      const filled = fill();
      await jest.advanceTimersByTimeAsync(100);
      await filled;
      const stale = submit("earlier");
      await jest.advanceTimersByTimeAsync(200);
      await stale;
      expect(clicked).not.toHaveBeenCalled();
      const done = Promise.all([submit(), submit()]);
      await jest.advanceTimersByTimeAsync(500);
      await done;
      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it("does not authorize a submit when both messages omit the fill id", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      const filled = autofillInit["fillForm"]({
        command: "fillForm",
        pageDetailsUrl: window.location.href,
        fillScript: { ...new AutofillScript(), script: [["fill_by_opid", "p", "filled"]] },
      });
      const done = autofillOverlayContentService.messageHandlers.submitFilledLoginForm({
        message: { command: "submitFilledLoginForm" },
      });
      await jest.advanceTimersByTimeAsync(500);
      await Promise.all([filled, done]);
      expect(clicked).not.toHaveBeenCalled();
    });

    it("discards an old fill", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      const filled = fill();
      await jest.advanceTimersByTimeAsync(10000);
      await filled;
      const done = submit();
      await jest.advanceTimersByTimeAsync(1000);
      await done;
      expect(clicked).not.toHaveBeenCalled();
    });

    it("leaves an edited password to the user", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");
      const filled = fill();
      await jest.advanceTimersByTimeAsync(100);
      await filled;
      (document.getElementById("p") as HTMLInputElement).value = "edited";
      const done = submit();
      await jest.advanceTimersByTimeAsync(1000);
      await done;
      expect(clicked).not.toHaveBeenCalled();
    });

    it("clicks the login button of the filled form", async () => {
      build(LOGIN_FORM);
      const clicked = clicks("go");

      await run();

      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it("reports the fill as over before the page navigates away", async () => {
      build(LOGIN_FORM);
      const order: string[] = [];
      document.getElementById("go")!.addEventListener("click", (e) => {
        e.preventDefault();
        order.push("click");
      });
      sendExtensionMessageSpy.mockImplementation(async (command: string, data: any) => {
        if (command === "updateIsFieldCurrentlyFilling" && data.isFieldCurrentlyFilling === false) {
          order.push("fill over");
        }
      });

      await run();

      expect(order).toEqual(["fill over", "click"]);
    });

    it("waits for the fill to put the password in", async () => {
      build(LOGIN_FORM);
      const password = document.getElementById("p") as HTMLInputElement;
      password.value = "";
      const clicked = clicks("go");

      const done = Promise.all([fill(), submit()]);
      await jest.advanceTimersByTimeAsync(10);
      expect(clicked).not.toHaveBeenCalled();
      expect(password.value).toBe("");
      await jest.advanceTimersByTimeAsync(800);
      await done;

      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it("leaves a username-only step to the user", async () => {
      build(
        '<form id="f"><input id="u" type="text" value="me"><button id="go" type="submit">Next</button></form>',
      );
      const clicked = clicks("go");

      await run();

      expect(clicked).not.toHaveBeenCalled();
    });

    it("leaves a form that also asks for a verification code to the user", async () => {
      build(
        '<form id="f"><input id="u" type="text" value="me"><input id="p" type="password" value="secret"><input id="code" type="text"><button id="go" type="submit">Log in</button></form>',
      );
      const clicked = clicks("go");

      await run();

      expect(clicked).not.toHaveBeenCalled();
    });

    it("leaves a form with a CAPTCHA to the user", async () => {
      build(
        '<form id="f"><input id="u" type="text" value="me"><input id="p" type="password" value="secret"><div class="g-recaptcha"></div><button id="go" type="submit">Log in</button></form>',
      );
      const clicked = clicks("go");

      await run();

      expect(clicked).not.toHaveBeenCalled();
    });

    it("does not click a login button that is disabled", async () => {
      build(LOGIN_FORM.replace('id="go"', 'id="go" aria-disabled="true"'));
      const clicked = clicks("go");

      await run();

      expect(clicked).not.toHaveBeenCalled();
    });

    it("submits the form itself when it has no login button", async () => {
      build(
        '<form id="f"><input id="u" type="text" value="me"><input id="p" type="password" value="secret"></form>',
      );
      const form = document.getElementById("f") as HTMLFormElement;
      form.requestSubmit = jest.fn();

      await run();

      expect(form.requestSubmit).toHaveBeenCalledTimes(1);
    });

    it("clicks the login button beside fields that are in no form", async () => {
      build(
        '<div id="box"><input id="u" type="text" value="me"><input id="p" type="password" value="secret"><button id="go" type="button">Sign in</button></div>',
      );
      const clicked = clicks("go");

      await run();

      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it("does nothing when no field was used", async () => {
      build(LOGIN_FORM);
      autofillOverlayContentService["mostRecentlyFocusedField"] = null;
      const clicked = clicks("go");

      await run();

      expect(clicked).not.toHaveBeenCalled();
    });
  });

  describe("destroy", () => {
    let autofillFieldElement: ElementWithOpId<FormFieldElement>;
    let autofillFieldData: AutofillField;
    let pageDetailsMock: AutofillPageDetails;

    beforeEach(() => {
      document.body.innerHTML = `
      <form id="validFormId">
        <input type="text" id="username-field" placeholder="username" />
        <input type="password" id="password-field" placeholder="password" />
      </form>
      `;

      autofillFieldElement = document.getElementById(
        "username-field",
      ) as ElementWithOpId<FormFieldElement>;
      autofillFieldElement.opid = "op-1";
      autofillFieldData = createAutofillFieldMock({
        opid: "username-field",
        form: "validFormId",
        placeholder: "username",
        elementNumber: 1,
      });
      const passwordFieldData = createAutofillFieldMock({
        opid: "password-field",
        form: "validFormId",
        elementNumber: 2,
        autoCompleteType: "current-password",
        type: "password",
      });
      pageDetailsMock = mock<AutofillPageDetails>({
        forms: { validFormId: mock<AutofillForm>() },
        fields: [autofillFieldData, passwordFieldData],
      });
      void autofillOverlayContentService.setupOverlayListeners(
        autofillFieldElement,
        autofillFieldData,
        pageDetailsMock,
      );
      autofillOverlayContentService["mostRecentlyFocusedField"] = autofillFieldElement;
      jest.spyOn(globalThis, "clearTimeout");
      jest.spyOn(globalThis.document, "removeEventListener");
      jest.spyOn(globalThis, "removeEventListener");
    });

    it("de-registers all global event listeners", () => {
      jest.spyOn(autofillOverlayContentService as any, "removeOverlayRepositionEventListeners");

      autofillOverlayContentService.destroy();

      expect(globalThis.document.removeEventListener).toHaveBeenCalledWith(
        EVENTS.VISIBILITYCHANGE,
        autofillOverlayContentService["handleVisibilityChangeEvent"],
      );
      expect(globalThis.removeEventListener).toHaveBeenCalledWith(
        EVENTS.FOCUSOUT,
        autofillOverlayContentService["handleWindowFocusOutEvent"],
      );
      expect(
        autofillOverlayContentService["removeOverlayRepositionEventListeners"],
      ).toHaveBeenCalled();
    });

    it("de-registers any event listeners that are attached to the form field elements", () => {
      jest.spyOn(autofillOverlayContentService as any, "removeCachedFormFieldEventListeners");
      jest.spyOn(autofillFieldElement, "removeEventListener");
      jest.spyOn(autofillOverlayContentService["formFieldElements"], "clear");

      autofillOverlayContentService.destroy();

      expect(
        autofillOverlayContentService["removeCachedFormFieldEventListeners"],
      ).toHaveBeenCalledWith(autofillFieldElement);
      expect(autofillFieldElement.removeEventListener).toHaveBeenCalledWith(
        EVENTS.BLUR,
        autofillOverlayContentService["handleFormFieldBlurEvent"],
      );
      expect(autofillFieldElement.removeEventListener).toHaveBeenCalledWith(
        EVENTS.KEYUP,
        autofillOverlayContentService["handleFormFieldKeyupEventAsListener"],
      );
      expect(autofillOverlayContentService["formFieldElements"].clear).toHaveBeenCalled();
    });

    it("clears all existing timeouts", () => {
      autofillOverlayContentService["focusInlineMenuListTimeout"] = setTimeout(jest.fn(), 100);
      autofillOverlayContentService["closeInlineMenuOnRedirectTimeout"] = setTimeout(
        jest.fn(),
        100,
      );

      autofillOverlayContentService.destroy();

      expect(clearTimeout).toHaveBeenCalledWith(
        autofillOverlayContentService["focusInlineMenuListTimeout"],
      );
      expect(clearTimeout).toHaveBeenCalledWith(
        autofillOverlayContentService["closeInlineMenuOnRedirectTimeout"],
      );
    });

    it("deletes all cached user filled field DOM elements", () => {
      autofillOverlayContentService["userFilledFields"] = {
        username: autofillFieldElement as FillableFormFieldElement,
      };

      autofillOverlayContentService.destroy();

      expect(autofillOverlayContentService["userFilledFields"]).toEqual(null);
    });
  });
});
