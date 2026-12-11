import { ChangeDetectionStrategy, Component, signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { BitIconButtonComponent, I18nMockService } from "@bitwarden/components";

import { PopupRouterCacheService } from "../view-cache/popup-router-cache.service";

import { PopupHeaderComponent } from "./popup-header.component";
import { PopupPageComponent } from "./popup-page.component";

@Component({
  template: `
    <popup-header [pageTitle]="pageTitle()" [showBackButton]="showBackButton()">
      <span data-testid="default">Default content</span>
      <span slot="end" data-testid="end">Pop out</span>
      <span slot="title-suffix" data-testid="title-suffix">Switch vault</span>
    </popup-header>
  `,
  imports: [PopupHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestHostComponent {
  readonly pageTitle = signal("Send");
  readonly showBackButton = signal(false);
}

describe("PopupHeaderComponent", () => {
  let fixture: ComponentFixture<TestHostComponent>;

  const titleBar = (): HTMLElement =>
    fixture.nativeElement.querySelector("[data-testid=title-bar]");
  const banners = (): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll("header"));
  const slot = (testId: string) => fixture.nativeElement.querySelector(`[data-testid=${testId}]`);

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [
        { provide: PopupPageComponent, useValue: { isScrolled: signal(false) } },
        { provide: PopupRouterCacheService, useValue: { back: jest.fn() } },
        {
          provide: I18nService,
          useValue: new I18nMockService({ back: "Back", appLogoLabel: "Bitwarden" }),
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();
  });

  it("exposes one banner landmark around the title bar", () => {
    expect(banners()).toHaveLength(1);
    expect(banners()[0].contains(titleBar())).toBe(true);
  });

  it("renders a single bar with no logo", () => {
    expect(fixture.nativeElement.querySelector("bit-svg")).toBeNull();
  });

  it("renders the title", () => {
    expect(fixture.nativeElement.querySelector("h1").textContent).toContain("Send");
  });

  it("renders default content alongside the title", () => {
    expect(slot("default")).not.toBeNull();
  });

  it("renders the end slot in the title bar", () => {
    expect(titleBar().contains(slot("end"))).toBe(true);
  });

  it("renders the title-suffix slot in the title bar", () => {
    expect(titleBar().contains(slot("title-suffix"))).toBe(true);
  });

  describe("back button", () => {
    const backButton = () =>
      fixture.debugElement
        .query(By.directive(BitIconButtonComponent))
        .injector.get(BitIconButtonComponent);

    it("is hidden without showBackButton", () => {
      expect(fixture.nativeElement.querySelector("button[bitIconButton]")).toBeNull();
    });

    it("is shown in the title bar with showBackButton", () => {
      fixture.componentInstance.showBackButton.set(true);
      fixture.detectChanges();

      const button = fixture.nativeElement.querySelector("button[bitIconButton]");
      expect(button).not.toBeNull();
      expect(titleBar().contains(button)).toBe(true);
    });

    it("keeps the default size and ghost styling", () => {
      fixture.componentInstance.showBackButton.set(true);
      fixture.detectChanges();

      expect(backButton().size()).toBe("default");
      expect(backButton().buttonType()).toBe("primaryGhost");
    });
  });
});
