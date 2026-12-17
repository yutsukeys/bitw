import { ComponentFixture, TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { EventCollectionService } from "@bitwarden/common/dirt/event-logs";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";

import { CopyCipherFieldService } from "../../services/copy-cipher-field.service";
import { SecondPasswordService } from "../../services/second-password.service";
import { lockedCard } from "../../spec/locked-card";

import { CardDetailsComponent } from "./card-details-view.component";

describe("CardDetailsComponent locked card", () => {
  const passwords = mock<SecondPasswordService>();
  const clipboard = mock<CopyCipherFieldService>();
  const values = { number: "0000123456", code: "123", expMonth: "07", expYear: "2040" };
  let fixture: ComponentFixture<CardDetailsComponent>;
  const value = (id: string) => fixture.nativeElement.querySelector("#" + id).value;

  beforeEach(() => {
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [CardDetailsComponent],
      providers: [
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: EventCollectionService, useValue: mock<EventCollectionService>() },
        { provide: CopyCipherFieldService, useValue: clipboard },
        { provide: SecondPasswordService, useValue: passwords },
      ],
    });
    fixture = TestBed.createComponent(CardDetailsComponent);
    fixture.componentRef.setInput("cipher", lockedCard());
    fixture.detectChanges();
  });

  async function click(action: string) {
    fixture.nativeElement.querySelector('[data-testid="' + action + '"]').click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it("masks both fields and does not copy after cancellation", async () => {
    passwords.reveal.mockResolvedValueOnce(undefined);
    await click("copy-number");
    expect(value("cardNumber")).toBe("•••• 3456");
    expect(value("securityCode")).toBe("•••");
    expect(clipboard.copy).not.toHaveBeenCalled();
  });

  it("opens both fields once for this view only, including copy-first", async () => {
    passwords.reveal.mockResolvedValue({ values });
    const card = fixture.componentInstance.cipher;
    expect(value("expiration")).toBe("•• / ••••");
    await click("copy-code");
    expect(clipboard.copy).toHaveBeenCalledWith(values.code, "securityCode", card, true);
    expect(value("cardNumber")).toBe(values.number);
    expect(value("securityCode")).toBe(values.code);
    await click("copy-expiration");
    expect(clipboard.copy).toHaveBeenCalledWith("07 / 2040", "expiration", card, true);
    await click("copy-number");
    expect(clipboard.copy).toHaveBeenCalledWith(values.number, "cardNumber", card, true);
    expect(passwords.reveal).toHaveBeenCalledTimes(1);
    expect(card.card.number).toBeUndefined();
    fixture.componentRef.setInput("cipher", lockedCard());
    fixture.detectChanges();
    expect(value("securityCode")).toBe("•••");
    await click("toggle-number");
    expect(passwords.reveal).toHaveBeenCalledTimes(2);
    await click("toggle-code");
    expect(value("cardNumber")).toBe("•••• 3456");
  });
});
