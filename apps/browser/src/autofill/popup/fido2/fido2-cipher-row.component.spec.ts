import { NO_ERRORS_SCHEMA } from "@angular/core";
import { TestBed } from "@angular/core/testing";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { Fido2CredentialView } from "@bitwarden/common/vault/models/view/fido2-credential.view";
import { ItemModule } from "@bitwarden/components";

import { CipherLabelPipe } from "../../../vault/popup/cipher-label.pipe";

import { Fido2CipherRowComponent } from "./fido2-cipher-row.component";

describe("Fido2CipherRowComponent", () => {
  it("shows the passkey site once and uses its username without changing the selected login", async () => {
    await TestBed.configureTestingModule({
      imports: [Fido2CipherRowComponent],
      providers: [{ provide: I18nService, useValue: { t: (key: string) => key } }],
    })
      .overrideComponent(Fido2CipherRowComponent, {
        set: { imports: [CipherLabelPipe, ItemModule], schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();
    const fixture = TestBed.createComponent(Fido2CipherRowComponent);
    const cipher = new CipherView();
    cipher.type = CipherType.Login;
    cipher.name = "";
    cipher.login.fido2Credentials = [
      Object.assign(new Fido2CredentialView(), { rpId: "rp.example", userName: "casey" }),
    ];
    fixture.componentRef.setInput("cipher", cipher);
    fixture.componentRef.setInput("title", "Select");
    const selected = jest.spyOn(fixture.componentInstance.onSelected, "emit");
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector("button");
    expect(button.textContent.replace(/\s/g, "")).toBe("rp.examplecasey");
    button.click();
    expect(selected).toHaveBeenCalledWith(cipher);
    expect(cipher.name).toBe("");
  });
});
