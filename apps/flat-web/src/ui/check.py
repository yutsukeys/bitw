"""Local browser checks for a built flat-web. Only the in-memory vault receives input."""

import re
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright


def exercise(page, url, output):
    page.set_default_timeout(30000)
    receipts = set()
    errors = []
    page.on("pageerror", lambda error: errors.append(error.name))
    output.mkdir(parents=True, exist_ok=True)
    loc = page.locator

    def start(state="unlocked", extra=""):
        page.goto(f"{url}?mock=1&state={state}&delay=20{extra}")
        loc("body.mock").wait_for(state="attached")
        assert page.title() == "Vault (mock)"
        if state == "unlocked":
            loc(".row").first.wait_for()

    def shot(name):
        assert not errors, (name, errors)
        assert page.evaluate("""() => [document.documentElement,
            ...document.querySelectorAll('.scroll,.sheet,.chips,.bar')].every(
            el=>el.scrollWidth<=el.clientWidth+1)"""), f"Overflow on {name}"
        path = output / f"{name}.png"
        page.screenshot(path=path, scale="css")
        assert path.stat().st_size > 1000
        receipts.add(name)

    def click(name, scope="body"):
        loc(scope).get_by_role("button", name=name, exact=True).first.click()

    def fill(label, value):
        page.get_by_label(label, exact=True).first.fill(value)

    def submit(*values, error=False):
        for i, value in enumerate(values):
            loc(".sheet input").nth(i).fill(value)
        loc(".sheet [type=submit]").click()
        if error:
            loc(".sheet .err").wait_for()
        else:
            loc(".sheet").wait_for(state="hidden")

    def route(path, ready):
        page.evaluate("path=>location.hash='#/'+path", path)
        page.wait_for_function("path=>document.querySelector('flat-app').route.name===path",
                               arg=path.split("/")[0] or "vault")
        loc(ready).first.wait_for()

    def item(key):
        route(f"item/{key}", ".head")
        page.wait_for_function("""key=>document.querySelector('flat-item-view')?.detail?.id===key""", arg=key)

    def bottom(selector):
        loc(selector).evaluate("e=>e.scrollTop=e.scrollHeight")

    def login(kind, password="password"):
        loc("select[name=server]").select_option("vw")
        loc("[name=email]").fill(f"{kind}@example.com")
        loc("[name=password]").fill(password)
        click("Log in")

    start("loggedOut")
    loc("flat-login input").first.wait_for()
    shot("01-login")
    login("demo", "wrong")
    loc(".err").wait_for()
    shot("02-login-error")
    login("fido")
    page.get_by_text("Back", exact=True).wait_for()
    shot("03-unsupported")
    click("Back")
    login("newdevice")
    loc("input[name=code]").wait_for()
    shot("04-new-device")
    click("Send code again")
    loc("input[name=code]").fill("000000")
    click("Continue")
    loc(".err").wait_for()
    loc("input[name=code]").fill("123456")
    click("Continue")
    loc(".row").first.wait_for()
    click("Lock")
    loc("flat-unlock input[name=password]").wait_for()
    shot("05-unlock")
    loc("[name=password]").fill("wrong")
    click("Unlock")
    loc(".err").wait_for()
    shot("06-unlock-error")
    loc("[name=password]").fill("password")
    click("Unlock")
    loc(".row").first.wait_for()
    start("loggedOut")
    login("2fa")
    loc("input[name=code]").wait_for()
    shot("07-authenticator")
    loc("input[name=code]").fill("000000")
    click("Continue")
    loc(".err").wait_for()
    click("Use email")
    shot("08-email")
    click("Send code again")
    loc("[name=remember]").check()
    loc("input[name=code]").fill("123456")
    click("Continue")
    loc(".row").first.wait_for()
    start()
    loc("[aria-label='Sync vault']:enabled").wait_for()
    shot("09-vault")
    for name in ["Login", "Card", "Identity", "Note", "SSH key", "All"]:
        page.get_by_role("tab", name=name, exact=True).click()
        assert loc(".row").count() > 0
        if name == "Card":
            shot("10-cards")
    loc("select[aria-label=Folder]").select_option("finance")
    fill("Search", "1337")
    assert loc(".row").count() == 1
    shot("11-search")
    fill("Search", "nomatch")
    shot("12-empty")
    fill("Search", "")
    loc(".folder-active").click()
    loc("a[href$=chase]").click()
    loc(".lk").first.wait_for()
    assert "•• / ••••" in loc("flat-item-view").inner_text()
    click("Not locked")
    loc("[aria-label='Hide Number']").wait_for()
    click("Locked with second password")
    loc("[aria-label='Show expiry']").wait_for()
    shot("13-locked")
    click("Show number")
    shot("14-reveal")
    submit("wrong", error=True)
    shot("15-reveal-error")
    submit("secret12")
    loc("[aria-label='Hide Number']").wait_for()
    assert "08 / 2029" in loc("flat-item-view").inner_text()
    shot("16-revealed")
    click("Hide Number")
    click("Show Number")
    click("Copy Expiry")
    page.wait_for_function("()=>document.querySelector('#toast')?.textContent==='Expiry copied'")
    item("citi")
    click("Copy number")
    loc("[aria-label='Hide Number']").wait_for()
    click("Forget now")
    loc("[aria-label='Show number']").wait_for()
    item("chase")
    click("Copy number")
    shot("13-copy")
    submit("wrong", error=True)
    submit("secret12")
    loc("[aria-label='Hide Number']").wait_for()
    page.wait_for_function("()=>document.querySelector('#toast')?.textContent==='Number copied'")
    page.evaluate("document.querySelector('flat-app').core.lock()")
    loc("flat-unlock").wait_for()
    assert not loc("flat-item-view").count()
    loc("[name=password]").fill("password")
    click("Unlock")
    loc(".lk").first.wait_for()
    click("Edit")
    loc(".locked").wait_for()
    shot("17-edit-locked")
    click("Save")
    loc(".lk").first.wait_for()
    click("Edit")
    click("Change")
    submit("secret12")
    shot("18-edit-open")
    fill("Number", "4111111111947654")
    click("Save")
    loc(".lk").first.wait_for()
    assert "7654" in loc("flat-item-view").inner_text()
    click("Edit")
    loc(".sw").first.click()
    page.get_by_label("Number", exact=True).first.wait_for()
    shot("19-remove-lock")
    click("Save")
    loc("[aria-label='Show Number']").wait_for()
    page.evaluate("document.querySelector('flat-app').core.forgetSecondPassword()")
    item("amex")
    shot("20-card")
    click("Edit")
    loc(".sw").first.click()
    click("Save")
    loc(".sheet").wait_for()
    shot("21-lock")
    submit("wrong", error=True)
    submit("secret12")
    loc(".lk").first.wait_for()
    item("github")
    loc(".totp").wait_for()
    assert loc(".f a").get_attribute("href").startswith("https://")
    shot("22-login-item")
    loc(".toggle").click()
    bottom("flat-item-view .scroll")
    shot("23-history")
    click("Edit")
    loc(".edit").wait_for()
    shot("24-edit-login")
    bottom(".edit")
    shot("25-fields")
    item("aws")
    assert not loc("flat-item-view .btn").count()
    shot("26-organisation")
    item("boa")
    shot("27-reprompt")
    click("Show contents")
    shot("28-master")
    submit("wrong", error=True)
    submit("password")
    loc("flat-item-view .f").first.wait_for()
    for key in ["me", "wifi", "deploy", "netflix", "other"]:
        item(key)
        shot("29-" + key)
        if key in ["me", "wifi"]:
            click("Edit")
            loc(".edit").wait_for()
            shot("30-edit-" + key)
    for kind in ["identity", "note", "card", "login"]:
        route("new/" + kind, ".edit")
        page.wait_for_function("kind=>document.querySelector('flat-item-edit')?.draft?.type===kind", arg=kind)
        loc(".edit").evaluate("e=>e.scrollTop=0")
        shot("31-new-" + kind)
        if kind == "identity":
            bottom(".edit")
            shot("32-identity-bottom")
    click("Generate password")
    shot("33-generator")
    click("Use this password")
    fill("Name", "Sample (test)")
    loc("[aria-label='Item folder']").select_option("__new")
    shot("34-folder")
    submit("Example")
    click("Add field")
    fill("Field name", "Example")
    fill("Field value", "Test")
    click("Cancel")
    shot("35-discard")
    click("Cancel", ".sheet")
    click("Save")
    loc(".head").wait_for()
    click("Move to trash")
    shot("36-confirm-trash")
    click("Move to trash", ".sheet")
    loc("flat-item-view").wait_for(state="detached")
    route("trash", ".list")
    shot("37-trash")
    loc("a[href$=twitter]").click()
    loc(".head").wait_for()
    shot("38-trash-item")
    click("Restore")
    loc(".head").wait_for(state="detached")
    loc("a[href$=oldcard]").click()
    click("Delete permanently")
    shot("39-confirm-delete")
    click("Delete", ".sheet")
    loc(".head").wait_for(state="detached")
    route("settings", "flat-settings")
    loc("select[name=autoLockMinutes]").select_option("1")
    assert loc("select[name=rememberSecondPassword]").input_value() == "5"
    shot("40-settings")
    click("Change")
    assert loc(".prompt-choices input:checked").count() == 3
    loc(".prompt-choices input[value=citi]").uncheck()
    shot("41-change")
    submit("wrong", "example1", "example1", error=True)
    submit("secret12", "example1", "example1")
    item("amex")
    click("Show number")
    submit("secret12", error=True)
    submit("example1")
    route("settings", "flat-settings")
    click("Undo last change")
    shot("41-undo")
    submit("example1", "wrongpassword", error=True)
    submit("example1", "secret12")
    loc(".sheet").wait_for(state="hidden")
    assert not page.get_by_text("Undo last change", exact=True).count()
    item("amex")
    click("Show number")
    submit("example1", error=True)
    submit("secret12")
    route("settings", "flat-settings")
    click("Log out")
    shot("42-log-out")
    click("Log out", ".sheet")
    loc("flat-login").wait_for()
    start(extra="&nosecond")
    route("new/card", ".edit")
    fill("Name", "Sample (test)")
    fill("Number", "4111111111111111")
    assert loc(".sw").first.is_checked()
    click("Save")
    loc(".sheet").wait_for()
    shot("43-first-lock")
    submit("short", "short", error=True)
    submit("example1", "example2", error=True)
    submit("example1", "example1")
    loc(".lk").first.wait_for()
    start(extra="&fresh")
    route("settings", "flat-settings")
    assert page.get_by_role("button", name="Change", exact=True).is_disabled()
    assert "That's right" in loc("flat-settings .hint").inner_text()
    shot("43-unconfirmed-settings")
    route("edit/chase", ".fld.locked")
    assert loc(".fld.locked button").is_disabled() and loc(".sw").first.is_disabled()
    assert "That's right" in loc("flat-item-edit .hint").first.inner_text()
    shot("43-unconfirmed-edit")
    assert page.evaluate("""async () => {
      const core = document.querySelector('flat-app').core;
      try { await core.changeSecondPassword('secret12', 'example1', ['chase']); }
      catch(e) { return e.name === 'SecondPasswordUnconfirmed' && !core.lastSecondPasswordChange(); }
      return false;
    }""")
    route("new/card", ".edit")
    fill("Name", "Another (test)")
    fill("Number", "4111111111111111")
    click("Save")
    loc(".sheet").wait_for()
    assert loc(".sheet input[type=password]").count() == 2
    submit("secret12", "example1", error=True)
    click("Cancel", ".sheet")
    item("chase")
    click("Show expiry")
    submit("secret12")
    click("That's right")
    page.get_by_text("That's right", exact=True).wait_for(state="hidden")
    item("citi")
    click("Forget now")
    click("Show security code")
    submit("wrongpassword", error=True)
    click("Cancel", ".sheet")
    start(extra="&stale")
    page.wait_for_function("()=>document.querySelector('flat-app').core.cardCheckStale()")
    route("settings", "flat-settings")
    assert page.get_by_role("button", name="Change", exact=True).is_disabled()
    route("edit/chase", ".fld.locked")
    assert loc(".fld.locked button").is_disabled() and loc(".sw").first.is_disabled()
    item("chase")
    click("Show expiry")
    submit("secret12")
    assert "another device" in loc("flat-item-view .hint.grow").first.inner_text()
    click("That's right")
    page.get_by_text("That's right", exact=True).wait_for(state="hidden")
    route("edit/chase", ".fld.locked")
    assert loc(".fld.locked button").is_enabled() and loc(".sw").first.is_enabled()
    start(extra="&offline")
    loc(".err").first.wait_for()
    shot("44-offline")
    assert not errors, errors
    assert len(receipts) == 56
    print(output.name, "passed", len(receipts), "screenshots", flush=True)


def run():
    root = Path(__file__).resolve().parents[2]
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "test-results"
    with subprocess.Popen(["node", "dev-server.mjs", "--port", "0", "--csp"],
                          cwd=root, stdout=subprocess.PIPE, text=True) as server:
        try:
            url = re.search(r"http://127.0.0.1:\d+/", server.stdout.readline())[0]
            with sync_playwright() as p:
                for engine, device in [(p.webkit, p.devices["iPhone 15"]),
                                       (p.chromium, {"viewport": {"width": 1120, "height": 800}})]:
                    browser = engine.launch()
                    # Smoke-test SDK startup in a fresh profile without entering credentials.
                    smoke = browser.new_page(**device)
                    smoke.goto(url + "?mock=0")
                    smoke.locator("flat-login").wait_for(timeout=10000)
                    assert smoke.title() == "Vault"
                    smoke.evaluate("""async () => {
                        await navigator.serviceWorker.ready;
                        if (!navigator.serviceWorker.controller) {
                            await new Promise(resolve => navigator.serviceWorker.addEventListener(
                                "controllerchange", resolve, {once: true}));
                        }
                    }""")
                    assert smoke.evaluate("""async () => {
                        const reg = await navigator.serviceWorker.ready;
                        const keys = await caches.keys();
                        const requests = await (await caches.open(keys[0])).keys();
                        return reg.updateViaCache === 'none' && keys.length === 1 &&
                            requests.filter(r=>r.url.endsWith('.wasm')).length === 2 &&
                            requests.every(r=>!['us','eu','vw'].includes(new URL(r.url).pathname.split('/')[1]));
                    }""")
                    smoke.close()
                    for theme in ["light", "dark"]:
                        page = browser.new_page(color_scheme=theme, **device)
                        if engine.name == "chromium":
                            page.context.grant_permissions(["clipboard-write"], origin=url)
                        exercise(page, url, output / f"{engine.name}-{theme}")
                        page.close()
                    browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)


if __name__ == "__main__":
    run()

