import {
  ChangeDetectionStrategy,
  Component,
  booleanAttribute,
  computed,
  inject,
  input,
  linkedSignal,
} from "@angular/core";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import {
  AsyncActionsModule,
  FunctionReturningAwaitable,
  IconButtonModule,
  TypographyModule,
} from "@bitwarden/components";

import { PopupRouterCacheService } from "../view-cache/popup-router-cache.service";

import { PopupPageComponent } from "./popup-page.component";

@Component({
  selector: "popup-header",
  templateUrl: "popup-header.component.html",
  imports: [TypographyModule, IconButtonModule, JslibModule, AsyncActionsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PopupHeaderComponent {
  private readonly popupRouterCacheService = inject(PopupRouterCacheService);

  /**
   * Optional so that a spec can render a bare `popup-header` without standing up the page it is
   * normally projected into.
   */
  private readonly page = inject(PopupPageComponent, { optional: true });

  /**
   * Background treatment of the page title bar.
   *
   * - `"default"` sits on an opaque background with a bottom border
   * - `"alt"` is transparent and borderless, for pages that paint their own background
   */
  readonly background = input<"default" | "alt">("default");

  /** Display the back button, which uses Location.back() to go back one page in history */
  readonly showBackButton = input(false, { transform: booleanAttribute });

  /** Title string that will be inserted as an h1 */
  readonly pageTitle = input.required<string>();

  /**
   * Async action that occurs when clicking the back button
   *
   * If unset, will call `location.back()`
   **/
  readonly backAction = input<FunctionReturningAwaitable>(async () => {
    return this.popupRouterCacheService.back();
  });

  /** Grows a border under an `alt` bar once the page moves. */
  private readonly pageScrolled = computed(() => this.page?.isScrolled() ?? false);

  /**
   * True once the page has scrolled at least once. The bar's border can change color in the first
   * change detection after it renders, and a transition present then animates the border from its
   * initial color instead of a scroll, which shows as a light line fading under the logo. The
   * transition is for scrolling, so it goes in only once a scroll has happened.
   */
  private readonly headerBorderAnimated = linkedSignal<boolean, boolean>({
    source: this.pageScrolled,
    computation: (scrolled, previous) => scrolled || (previous?.value ?? false),
  });

  /**
   * The header paints `header` itself rather than a descendant, which is what keeps it reachable by
   * the `[&_header]:` overrides the default password manager prompt relies on.
   */
  protected readonly headerClasses = computed(() => {
    const classes = [
      "tw-py-3",
      "bit-compact:tw-py-2",
      // End padding is less than start padding to prioritize visual alignment when icon buttons are
      // used at the end of the `end` slot. Other elements used there may need their own margin or
      // padding to achieve visual alignment.
      "tw-pe-1",
      "bit-compact:tw-pe-0.5",
      ...(this.headerBorderAnimated() ? ["tw-transition-colors", "tw-duration-200"] : []),
      "tw-border-0",
      "tw-border-b",
      "tw-border-solid",
    ];

    classes.push(
      "tw-bg-bg-primary",
      this.background() === "alt" && !this.pageScrolled()
        ? "tw-border-transparent"
        : "tw-border-border-base",
    );

    /** The back button's own padding stands in for the bar's start padding. */
    classes.push(
      ...(this.showBackButton()
        ? ["tw-ps-1", "bit-compact:tw-ps-0"]
        : ["tw-ps-4", "bit-compact:tw-ps-3"]),
    );

    return classes.join(" ");
  });
}
