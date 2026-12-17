import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SECOND_PASSWORD_MIN_LENGTH } from "@bitwarden/common/vault/second-password";
import { DIALOG_DATA, DialogRef } from "@bitwarden/components";

import { SecondPasswordComponent, SecondPasswordMode } from "./second-password.component";

describe("SecondPasswordComponent", () => {
  const dialog = mock<DialogRef<string>>();

  function setup(mode: SecondPasswordMode | "change") {
    dialog.close.mockClear();
    TestBed.configureTestingModule({
      imports: [SecondPasswordComponent],
      providers: [
        {
          provide: DIALOG_DATA,
          useValue:
            mode === "change"
              ? {
                  cards: [
                    { id: "one", name: "Card", locked: true },
                    { id: "two", name: "Ordinary", locked: false },
                  ],
                }
              : mode,
        },
        { provide: DialogRef, useValue: dialog },
        { provide: I18nService, useValue: { t: (key: string) => key } },
      ],
    });
    const fixture = TestBed.createComponent(SecondPasswordComponent);
    fixture.detectChanges();
    return fixture;
  }

  it("requires six characters and confirmation on setup only", async () => {
    const fixture = setup("set");
    const component = fixture.componentInstance;
    component["form"].patchValue({ password: "short", confirm: "short" });
    await component["submit"]();
    component["form"].patchValue({ password: "longer", confirm: "different" });
    await component["submit"]();
    expect(dialog.close).not.toHaveBeenCalled();
    expect(component["mismatch"]()).toBe(true);
    component["form"].patchValue({ password: "longer", confirm: "longer" });
    await component["submit"]();
    expect(dialog.close).toHaveBeenCalledWith("longer");
    expect(component["form"].value.password).toBe("");
  });

  it("requires the current password and a matching new pair, then clears all three", async () => {
    const fixture = setup("change");
    const component = fixture.componentInstance;
    expect(fixture.nativeElement.querySelectorAll('input[type="password"]')).toHaveLength(3);
    const password = "a".repeat(SECOND_PASSWORD_MIN_LENGTH);
    const short = password.slice(1);
    const form = component["form"];
    form.setValue({ current: "", password, confirm: password });
    await component["submit"]();
    form.setValue({ current: "old", password: short, confirm: short });
    await component["submit"]();
    form.setValue({ current: "old", password, confirm: "different" });
    await component["submit"]();
    expect(dialog.close).not.toHaveBeenCalled();
    expect(component["mismatch"]()).toBe(true);
    form.patchValue({ confirm: password });
    await component["submit"]();
    expect(dialog.close).toHaveBeenCalledWith({ current: "old", password, selected: ["one"] });
    expect(form.getRawValue()).toEqual({ current: "", password: "", confirm: "" });
  });

  it("requires both current and previous passwords for undo", async () => {
    const fixture = setup("undo");
    const component = fixture.componentInstance;
    expect(fixture.nativeElement.querySelectorAll('input[type="password"]')).toHaveLength(2);
    component["form"].patchValue({ current: "current" });
    await component["submit"]();
    expect(dialog.close).not.toHaveBeenCalled();
    component["form"].patchValue({ password: "previous" });
    await component["submit"]();
    expect(dialog.close).toHaveBeenCalledWith({
      current: "current",
      password: "previous",
      selected: [],
    });
  });

  it("shows the rejection message and requires a single nonempty entry on retry", async () => {
    const fixture = setup("retry");
    const component = fixture.componentInstance;
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      "inlineMenuSecondPasswordInvalid",
    );
    expect(fixture.nativeElement.querySelector("#second-password_input_confirm")).toBeNull();
    await component["submit"]();
    expect(dialog.close).not.toHaveBeenCalled();
    component["form"].patchValue({ password: "retry-entry" });
    await component["submit"]();
    expect(dialog.close).toHaveBeenCalledWith("retry-entry");
  });
});
