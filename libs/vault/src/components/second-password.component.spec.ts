import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { DIALOG_DATA, DialogRef } from "@bitwarden/components";

import { SecondPasswordComponent, SecondPasswordMode } from "./second-password.component";

describe("SecondPasswordComponent", () => {
  const dialog = mock<DialogRef<string>>();

  function setup(mode: SecondPasswordMode) {
    dialog.close.mockClear();
    TestBed.configureTestingModule({
      imports: [SecondPasswordComponent],
      providers: [
        { provide: DIALOG_DATA, useValue: mode },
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
    component["form"].setValue({ password: "short", confirm: "short" });
    await component["submit"]();
    component["form"].setValue({ password: "longer", confirm: "different" });
    await component["submit"]();
    expect(dialog.close).not.toHaveBeenCalled();
    expect(component["mismatch"]()).toBe(true);
    component["form"].setValue({ password: "longer", confirm: "longer" });
    await component["submit"]();
    expect(dialog.close).toHaveBeenCalledWith("longer");
    expect(component["form"].value.password).toBe("");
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
