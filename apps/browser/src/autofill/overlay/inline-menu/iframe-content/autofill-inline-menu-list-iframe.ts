import { AutofillOverlayPort } from "../../../enums/autofill-overlay.enum";
import { INLINE_MENU_LIST_MAX_HEIGHT } from "../abstractions/autofill-inline-menu-list";

import { AutofillInlineMenuIframeElement } from "./autofill-inline-menu-iframe-element";

export class AutofillInlineMenuListIframe extends AutofillInlineMenuIframeElement {
  constructor(element: HTMLElement) {
    super(
      element,
      AutofillOverlayPort.List,
      {
        height: "0px",
        minWidth: "260px",
        maxHeight: `${INLINE_MENU_LIST_MAX_HEIGHT}px`,
        boxShadow: "0 6px 24px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.04)",
        borderRadius: "8px",
        borderWidth: "1px",
        borderStyle: "solid",
        borderColor: "#e3e3e7",
        backgroundColor: "#ffffff",
      },
      chrome.i18n.getMessage("bitwardenVault"),
    );
  }
}
