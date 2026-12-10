import { AutofillOverlayPort } from "../../../enums/autofill-overlay.enum";

import { AutofillInlineMenuIframeElement } from "./autofill-inline-menu-iframe-element";

export class AutofillInlineMenuButtonIframe extends AutofillInlineMenuIframeElement {
  constructor(element: HTMLElement) {
    super(
      element,
      AutofillOverlayPort.Button,
      {
        background: "transparent",
        border: "none",
        // The icon's page is always light. A frame whose colour scheme differs from its page's is
        // painted with an opaque backdrop, and Firefox resolves an unknown value such as "auto" from
        // the host page's <meta name="color-scheme">, so on a dark page the icon got a white square.
        colorScheme: "light",
      },
      chrome.i18n.getMessage("bitwardenOverlayButton"),
      chrome.i18n.getMessage("bitwardenOverlayMenuAvailable"),
    );
  }
}
