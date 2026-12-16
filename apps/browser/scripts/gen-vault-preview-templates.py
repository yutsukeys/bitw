"""Cut the vault preview's markup out of a capture of the rendered vault tab and write it as TS templates.

usage: python gen-vault-preview-templates.py <capture.html> src/platform/popup/shell/vault-preview.templates.ts

The capture is `document.body.innerHTML` of the toolbar popup on the vault tab, opened over a site
that has autofill suggestions (logins and a card), an "Other ... sites" section and "All items",
with HTML comments, `_ngcontent-*`/`_nghost-*` and `ng-reflect-*` attributes and `ng-*` classes
removed. Every vault value in it is replaced by a placeholder; what is left is the app's own markup
and classes. Regenerate the templates whenever the vault tab's markup changes, and compare a
screenshot of the preview with one of the app's page (they should match pixel for pixel).
"""
import re
import sys

src, out = sys.argv[1], sys.argv[2]
s = open(src, encoding="utf-8").read()


def cut(text, start, end, include_end=False):
    i = text.index(start)
    j = text.index(end, i)
    return text[i : j + (len(end) if include_end else 0)]


def sub1(text, old, new):
    if text.count(old) < 1:
        raise SystemExit(f"not found: {old[:80]!r}")
    return text.replace(old, new)


# ---- page head: everything before the list, after the app root ----
app = s[s.index("<app-root") :]
app = app[app.index(">") + 1 :]
head = app[: app.index('<vault-fade-in-out class="">') + len('<vault-fade-in-out class="">')]
trap = '<div tabindex="0" aria-hidden="true" style="position: fixed; width: 0px; height: 0px; overflow: hidden;" class=""></div>'
head = head.replace(trap, "")
head = sub1(head, "> Vault </h1>", "> ${t.vault} </h1>")
head = sub1(head, 'aria-label="Add"', 'aria-label="${t.add}"')
head = sub1(head, 'aria-label="Manage items"', 'aria-label="${t.manageItems}"')
head = sub1(head, 'aria-label="Lock now"', 'aria-label="${t.lockNow}"')
head = sub1(head, '<span class="tw-sr-only">Search</span>', '<span class="tw-sr-only">${t.search}</span>')
head = sub1(head, 'placeholder="Search"', 'placeholder="${t.search}"')
types = cut(head, '<div role="group" class="fv-types"', "</div>", include_end=True)
head = head.replace(types, "${types}")
type_all = cut(types, '<button type="button" id="vault-header_button_type-all"', "</button>", include_end=True)
type_one = cut(types, '<button type="button" class="fv-type" id="vault-header_button_type-1"', "</button>", include_end=True)
types_open = types[: types.index(">") + 1]
types_open = sub1(types_open, 'aria-label="Type"', 'aria-label="${t.type}"')
type_all = sub1(type_all, " All </button>", " ${t.all} </button>")
type_one = sub1(type_one, 'id="vault-header_button_type-1"', 'id="vault-header_button_type-${type}"')
type_one = sub1(type_one, " Login </button>", " ${label} </button>")

# ---- page tail: after the list, with the tab bar ----
tail = app[app.index("</vault-fade-in-out>") : app.index("</app-tabs-v2></div>") + len("</app-tabs-v2></div>")] + "</div>"
for label in ["Vault", "Generator", "Settings"]:
    key = label.lower()
    tail = sub1(tail, f'title="{label}" aria-label="{label}"', f'title="${{t.{key}}}" aria-label="${{t.{key}}}"')
    tail = sub1(tail, f"> {label} </span>", f"> ${{t.{key}}} </span>")

# ---- sections ----
sec_auto = cut(s, "<app-autofill-vault-list-items", "</app-autofill-vault-list-items>", include_end=True)
sec_other = cut(s, '<app-vault-list-items-container id="otherSites"', "</app-vault-list-items-container>", include_end=True)
sec_all = cut(s, '<app-vault-list-items-container id="allItems"', "</app-vault-list-items-container>", include_end=True)

group = cut(sec_auto, "<bit-item-group", "</bit-item-group>", include_end=True)
group_open = group[: group.index('style="transform: translateY(0px);">') + len('style="transform: translateY(0px);">')]
# The virtual scroll's own CSS (absolute content wrapper inside a relative viewport sized by the
# spacer) is injected only when the app creates its first viewport. The preview is on screen before
# that, so it carries those rules inline: its layout is then the same before and after they load.
group_open = sub1(
    group_open,
    'class="cdk-virtual-scroll-viewport cdk-virtual-scroll-orientation-vertical"',
    'class="cdk-virtual-scroll-viewport cdk-virtual-scroll-orientation-vertical" style="display: block; position: relative;"',
)
group_open = sub1(
    group_open,
    'style="transform: translateY(0px);">',
    'style="position: absolute; top: 0; left: 0; width: 100%; min-width: 100%; transform: translateY(0px);">',
)
group_close = '</div><div class="cdk-virtual-scroll-spacer" style="height: ${height}px;"></div></cdk-virtual-scroll-viewport></bit-item-group>'
subheader = cut(sec_auto, "<h3 ", "</h3>", include_end=True)
subheader = re.sub(r"> [^<]+ </h3>", "> ${label} </h3>", subheader)

info_raw = cut(sec_auto, "<app-simplified-autofill-info", "</app-simplified-autofill-info>", include_end=True)
info = sub1(info_raw, 'title="Open simplified autofill popover" aria-label="Open simplified autofill popover"', 'title="${t.openSimplifiedAutofillPopover}" aria-label="${t.openSimplifiedAutofillPopover}"')

# header of a plain (not collapsible) section: up to the first item group
plain_open = sec_auto[: sec_auto.index("<bit-item-group")]
plain_open = sub1(plain_open, info_raw, "${info}")
plain_open = re.sub(r"> [^<]+ </h2>", "> ${title} </h2>", plain_open)
plain_open = re.sub(r"<span> \d+ </span>", "<span> ${count} </span>", plain_open)
auto_open = plain_open[: plain_open.index("<app-vault-list-items-container")]
container_open = plain_open[len(auto_open) :]
# The tip line (shown under the heading when the page has no login to suggest)
tip = '<div bittypography="body2" class="tw-text-muted tw-px-1 tw-mb-2 !tw-mb-0 !tw-text-sm"> ${t.autofillSuggestionsTip} </div>'
plain_close = "</section></bit-section></app-vault-list-items-container>"
other_open = sec_other[: sec_other.index("<bit-item-group")]
other_open = re.sub(r"> [^<]+ </h2>", "> ${title} </h2>", other_open)
other_open = re.sub(r"<span> \d+ </span>", "<span> ${count} </span>", other_open)

all_open = sec_all[: sec_all.index("<bit-item-group")]
all_open = re.sub(r"> [^<]+ </h2>", "> ${title} </h2>", all_open)
all_open = re.sub(r"> \d+ </span>", "> ${count} </span>", all_open)
all_close = "</bit-disclosure></section></bit-section></app-vault-list-items-container>"
if not sec_all.endswith(all_close):
    raise SystemExit("unexpected all items close")

# ---- rows ----
rows = re.findall(r"<bit-item .*?</bit-item>", s, flags=re.S)
fill_row = next(r for r in rows if "Fill </button>" in r)
launch_row = next(r for r in rows if "Launch website" in r)
row = fill_row
title = re.search(r'title="([^"]*)" aria-label="\1"', row).group(1)
row = row.replace(f'title="{title}" aria-label="{title}"', 'title="${title}" aria-label="${title}"')
icon = cut(row, "<app-vault-icon>", "</app-vault-icon>", include_end=True)
row = row.replace(icon, "<app-vault-icon>${icon}</app-vault-icon>")
row = re.sub(r'<span data-testid="item-name">[^<]*</span>', '<span data-testid="item-name">${name}</span>', row)
row = re.sub(r'<span slot="secondary">[^<]*</span>', '<span slot="secondary">${subtitle}</span>', row)
end_open = '<div data-bit-item-end-slot="" class="tw-flex tw-items-center [&amp;:has(&gt;button[bitIconButton]:last-child,&gt;*:last-child_button[bitIconButton])]:tw-pe-2 bit-compact:!tw-pe-2 tw-pe-3">'
k = row.index(end_open) + len(end_open)
row_end_content = row[k : row.rindex("</div></bit-item>")]
row = row[:k] + "${end}" + "</div></bit-item>"
# The app tags each row with its item id; the capture holds a real one.
row, tagged = re.subn(r' data-cipher-id="[^"]*"', ' data-cipher-id="${id}"', row, count=1)
if tagged != 1:
    raise SystemExit("rows are expected to carry data-cipher-id")

fill_btn = cut(row_end_content, "<bit-item-action", "</bit-item-action>", include_end=True)
fill_btn = sub1(fill_btn, " Fill </button>", " ${t.fill} </button>")
fill_title = re.search(r'title="([^"]*)" aria-label="\1"', fill_btn).group(1)
fill_btn = sub1(fill_btn, f'title="{fill_title}" aria-label="{fill_title}"', 'title="${title}" aria-label="${title}"')
copy_btn = cut(row_end_content, "<app-item-copy-actions>", "</app-item-copy-actions>", include_end=True)
copy_btn = sub1(copy_btn, 'aria-label="Copy"', 'aria-label="${t.copy}"')
more_btn = cut(row_end_content, "<app-item-more-options>", "</app-item-more-options>", include_end=True)
more_btn = sub1(more_btn, 'aria-label="More options"', 'aria-label="${t.moreOptionsLabelNoPlaceholder}"')
launch_btn = cut(launch_row, '<bit-item-action class="[&amp;&gt;button]:tw-relative"><button type="button" biticonbutton="bwi-external-link"', "</bit-item-action>", include_end=True)
launch_btn = sub1(launch_btn, 'aria-label="Launch website"', 'aria-label="${t.launchWebsite}"')

icon_wrap_open = '<div aria-hidden="true" class="tw-flex tw-justify-center tw-items-center">'
if icon_wrap_open not in icon:
    raise SystemExit("unexpected icon markup")

for piece in [head, tail, row, group_open, plain_open, other_open, all_open, fill_btn, copy_btn, more_btn, launch_btn, info, subheader]:
    if "`" in piece or "\\" in piece:
        raise SystemExit("template would need escaping")


def lit(x):
    return "`" + x + "`"


ts = f"""// Generated by apps/browser/scripts/gen-vault-preview-templates.py from a capture of the rendered
// vault tab: the markup is the full popup's own, so the preview and the page that replaces it look
// the same. Regenerate it when the vault tab's markup changes; values are filled in only through
// the functions below.

import type {{ PreviewStrings }} from "../../../vault/vault-preview.types";


type T = PreviewStrings;

export const typesTemplate = (t: T, tabs: string) =>
  {lit(types_open)} + {lit(type_all)} + tabs + "</div>";

export const typeTemplate = (type: number | string, label: string) => {lit(type_one)};

export const headTemplate = (t: T, types: string) => {lit(head)};

export const tailTemplate = (t: T) => {lit(tail)};

export const autofillOpen = (t: T, title: string, count: number, info: string, tip: string) =>
  {lit(auto_open + container_open)} + tip;

export const autofillClose = {lit(plain_close + "</app-autofill-vault-list-items>")};

export const otherSitesOpen = (title: string, count: number) => {lit(other_open)};

export const plainClose = {lit(plain_close)};

export const allItemsOpen = (title: string, count: number) => {lit(all_open)};

export const allItemsClose = {lit(all_close)};

export const infoTemplate = (t: T) => {lit(info)};

export const tipTemplate = (t: T) => {lit(tip)};

export const subheaderTemplate = (label: string) => {lit(subheader)};

export const groupOpen = {lit(group_open)};

export const groupClose = (height: number) => {lit(group_close)};

export const rowTemplate = (
  id: string,
  title: string,
  icon: string,
  name: string,
  subtitle: string,
  end: string,
) => {lit(row)};

export const fillTemplate = (t: T, title: string) => {lit(fill_btn)};

export const launchTemplate = (t: T) => {lit(launch_btn)};

export const copyTemplate = (t: T) => {lit(copy_btn)};

export const moreTemplate = (t: T) => {lit(more_btn)};

export const ICON_OPEN = {lit(icon_wrap_open)};
"""
open(out, "w", encoding="utf-8", newline="\n").write(ts)
print("wrote", out, len(ts))
