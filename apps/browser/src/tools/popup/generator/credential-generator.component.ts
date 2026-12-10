import { Component } from "@angular/core";
import { RouterModule } from "@angular/router";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { IconButtonModule } from "@bitwarden/components";
import { GeneratorModule } from "@bitwarden/generator-components";

import { LockButtonComponent } from "../../../auth/popup/account-switching/lock-button.component";
import { PopOutComponent } from "../../../platform/popup/components/pop-out.component";
import { PopupHeaderComponent } from "../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../platform/popup/layout/popup-page.component";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "credential-generator",
  templateUrl: "credential-generator.component.html",
  imports: [
    GeneratorModule,
    IconButtonModule,
    JslibModule,
    LockButtonComponent,
    PopOutComponent,
    PopupHeaderComponent,
    PopupPageComponent,
    RouterModule,
  ],
})
export class CredentialGeneratorComponent {}
