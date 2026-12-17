"""Live PWA check on iPhone 15 WebKit. Set BW_TEST_PW for the Vaultwarden test account."""
import os
import re
import secrets
import subprocess
import sys
import traceback
from types import SimpleNamespace

from playwright.sync_api import sync_playwright

from card_webkit import click, report, sign_in, submit, verify_change_and_undo, visit
from run_harness import APP, check, cleanup


def exercise(page, names, master):
    pw, wrong = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
    cid = page.evaluate("""async ([name,pw]) => {
      const card = {number:'4111111111111111',code:'123',expMonth:'07',expYear:'2032',
        lock:{mode:'lock',secondPassword:pw,newSecondPassword:true}};
      const id = await core.save({type:'card',name,fields:[],favorite:false,card});
      core.forgetSecondPassword();
      return id;
    }""", [names[0], pw])
    show = "[aria-label='Show expiry']"
    opened = page.locator("[aria-label='Hide Number']")
    forget = page.get_by_role("button", name="Forget now", exact=True)
    setting = page.locator("select[name=rememberSecondPassword]")

    def settings():
        visit(page, "settings", "flat-settings")

    def card():
        settings()
        visit(page, "item/" + cid, show)

    def ask():
        click(page, "Show expiry")
        page.locator(".sheet input[type=password]").wait_for()
        submit(page, pw)
        opened.wait_for()

    settings()
    check(setting.input_value() == "5", "default")
    card()
    check(not forget.count(), "unexpected memory")
    ask()
    forget.wait_for()
    page.clock.fast_forward(150000)
    card()
    click(page, "Show number")
    opened.wait_for()
    page.clock.fast_forward(90000)
    visit(page, "new/card", "form.edit")
    for label, value in [("Name", names[1]), ("Number", "4111111111111111"),
                         ("Security code", "123"), ("Year", "2032")]:
        page.get_by_label(label, exact=True).first.fill(value)
    page.locator("form.edit .two.tight select").select_option(label="07")
    click(page, "Save")
    page.locator(show).wait_for()
    forget.wait_for()
    check(page.evaluate("""async name => {
      await core.sync();
      const item = core.items().find(i=>i.name===name);
      return item?.cardLocked && core.secondPasswordRemembered();
    }""", names[1]), "new lock")
    page.clock.fast_forward(240000)
    click(page, "Copy expiry")
    opened.wait_for()
    page.wait_for_function("()=>document.querySelector('#toast')?.textContent==='Expiry copied'")
    report("One prompt for two reveals, a new locked card and native copy across sliding deadlines")
    page.clock.fast_forward(300001)
    page.locator(show).wait_for()
    check(not forget.count(), "expiry")
    click(page, "Show expiry")
    submit(page, wrong, wrong=True)
    check(page.evaluate("()=>!core.secondPasswordRemembered()"), "wrong password remembered")
    click(page, "Cancel")
    ask()
    click(page, "Forget now")
    page.locator(show).wait_for()
    ask()
    report("Idle expiry, wrong entry and Forget now required fresh prompts")

    settings()
    click(page, "Lock vault")
    page.locator("flat-unlock input[name=password]").fill(master)
    click(page, "Unlock")
    page.locator("flat-settings").wait_for()
    card()
    ask()
    settings()
    click(page, "Change")
    fields = page.locator(".sheet input[type=password]")
    check(fields.count() == 3 and all(not f.input_value() for f in fields.all()), "change fields")
    click(page, "Cancel")
    report("Vault lock forgot the key and Change still requested current, new and repeated passwords")
    setting.select_option("0")
    page.wait_for_function("()=>core.settings().rememberSecondPassword===0")
    for _ in range(2):
        card()
        ask()
        check(not forget.count(), "Every time")
    report("Every time prompted on each visit")
    settings()
    setting.select_option("untilLock")
    page.wait_for_function("()=>core.settings().rememberSecondPassword==='untilLock'")
    card()
    ask()
    page.clock.fast_forward(960000)
    forget.wait_for()
    ids = page.evaluate("""names=>names.map(name=>core.items().find(i=>
      i.name===name && i.name.endsWith('(test)') && i.type==='card' && !i.organizationName)?.id)
    """, names)
    check(all(ids) and ids[0] == cid and len(set(ids)) == 2, "test selection")
    writes = []

    def guard(route):
        req = route.request
        if req.method != "GET":
            writes.append(req.method)
            match = re.search(r"/api/ciphers/([^/?]+)(?:\?|$)", req.url)
            if req.method != "PUT" or not match or match[1] not in ids:
                return route.abort()
        route.continue_()

    page.route("**/vw/api/**", guard)
    try:
        verify_change_and_undo(page, ids, pw, writes)
    finally:
        page.unroute("**/vw/api/**", guard)


def run(url, p):
    master = os.environ["BW_TEST_PW"]
    names = [f"PWA memory {secrets.token_hex(10)} (test)" for _ in range(2)]
    browser = p.webkit.launch()
    page = browser.new_page(**p.devices["iPhone 15"], service_workers="block")
    errors = []
    page.on("pageerror", lambda e: errors.append(e.name))
    page.clock.install()
    sign_in(page, url, SimpleNamespace(server="vw"), "yuzekeys@gmail.com", master)
    check(page.evaluate("names=>!core.items().some(i=>names.includes(i.name))", names), "collision")
    try:
        exercise(page, names, master)
        check(not errors, "page error")
    finally:
        if page.evaluate("()=>core.state().status==='locked'"):
            check(page.evaluate("pw=>core.unlock(pw)", master), "unlock for cleanup")
        cleanup(page, names)
        report("Verified removal of this run's test cards after sync")
        browser.close()


if __name__ == "__main__":
    try:
        with subprocess.Popen(["node", str(APP / "build.mjs"), "--serve", "--port=0"], cwd=APP,
                              stdout=subprocess.PIPE, text=True, encoding="utf8") as proc:
            try:
                url = next(re.search(r"http://127\.0\.0\.1:\d+/", line)[0]
                           for line in proc.stdout if "flat-web dev server:" in line)
                with sync_playwright() as p:
                    run(url, p)
            finally:
                proc.terminate()
                proc.wait(timeout=10)
        report("PASS")
    except Exception as error:
        # Playwright failures can include vault data.
        print("FAIL", type(error).__name__, [f.lineno for f in traceback.extract_tb(error.__traceback__)
                                             if f.filename == __file__], flush=True)
        sys.exit(1)
