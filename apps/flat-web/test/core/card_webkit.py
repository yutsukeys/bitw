"""Run the release UI on iPhone WebKit against an isolated test account.

py -3 apps/flat-web/test/core/card_webkit.py vw OUTPUT    (BW_TEST_PW in environment)
py -3 apps/flat-web/test/core/card_webkit.py us OUTPUT --account PATH
Only random, exact "(test)" names from this run may be written. Never print page contents.
"""
import argparse
import json
import os
import re
import secrets
import subprocess
import sys
import time
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright

from run_harness import APP, check, cleanup, new_device_code


def report(name):
    print(name, flush=True)


def vector():
    source = (APP.parents[1] / "libs/common/src/vault/second-password/legacy.spec.ts").read_text()
    pw = re.search(r'const FIXED_PASSWORD = "([^"]+)"', source)[1]
    envelope = "".join(re.findall(r"'([^']+)'", source.split("const FIXED_VECTOR =")[1].split(";")[0]))
    check(json.loads(envelope)["v"] == 1, "invalid fixture")
    return pw, envelope


def visit(page, route, selector):
    page.evaluate("path => location.hash = '#/' + path", route)
    page.locator(selector).first.wait_for()


def click(page, text):
    page.get_by_role("button", name=text, exact=True).first.click()


def submit(page, *values, wrong=False):
    for index, value in enumerate(values):
        page.locator(".sheet input[type=password]").nth(index).fill(value)
    page.locator(".sheet button[type=submit]").click()
    if wrong:
        page.locator(".sheet .err").wait_for()
    else:
        page.locator(".sheet").wait_for(state="hidden")


def shots(page, output, name):
    for theme in ("light", "dark"):
        page.emulate_media(color_scheme=theme)
        page.wait_for_function("dark=>matchMedia('(prefers-color-scheme: dark)').matches===dark",
                               arg=theme == "dark")
        check(page.evaluate("""() => [...document.querySelectorAll('.sheet,.scroll,.bar')].every(
            e => e.scrollWidth <= e.clientWidth + 1)"""), "horizontal overflow")
        path = output / f"{name}-{theme}.png"
        page.screenshot(path=path, scale="css", mask=[
            page.locator("flat-settings .f:first-child .v"),
            page.locator(".prompt-choices label:not([data-test]) span")
        ], mask_color="#777777", style="""
          flat-settings .f:first-child .v, .prompt-choices label:not([data-test]) span,
          flat-list, #toast {visibility:hidden !important}
        """)
        check(path.stat().st_size > 1500, "empty screenshot")
    page.emulate_media(color_scheme="light")


def sign_in(page, url, args, email, master):
    page.goto(url)
    page.locator("flat-login select").select_option(args.server)
    page.locator("flat-login input[name=email]").fill(email)
    page.locator("flat-login input[name=password]").fill(master)
    since = time.time()
    click(page, "Log in")
    page.locator("flat-list, flat-login [name=code], flat-login .err").first.wait_for()
    if page.locator("flat-login [name=code]").count():
        check(args.server == "us", "unexpected device challenge")
        code = new_device_code(args.account.with_name("mailbox.py"), since)
        page.locator("[name=code]").fill(code)
        click(page, "Continue")
    page.locator("flat-list [aria-label='Sync vault']:enabled").wait_for()
    page.evaluate("window.core = document.querySelector('flat-app').core; void 0")
    check(page.evaluate("s=>core.state().server===s && !core.hasCardCheck()", args.server), "session")
    report("Signed in, fresh device")


def fresh_profile(page, browser, device, url, master, ids, names, pw):
    # Reuse just the encrypted snapshot and session. The new context syncs with a token refresh.
    cid = ids[0]
    state = page.context.storage_state(indexed_db=True)
    for origin in state["origins"]:
        for db in origin["indexedDB"]:
            for store in db["stores"]:
                store["records"] = [r for r in store["records"] if r.get("key") in ("session", "vault", "device")]
    ctx = browser.new_context(**device, storage_state=state, service_workers="block")
    try:
        fresh = ctx.new_page()
        fresh.set_default_timeout(25000)
        writes = []
        errors = []
        fresh.on("pageerror", lambda e: errors.append(e.name))

        def guard(route):
            req = route.request
            if req.method != "GET":
                match = re.search(r"/api/ciphers/([^/?]+)(?:\?|$)", req.url)
                writes.append(req.method)
                if req.method != "PUT" or not match or match[1] not in ids:
                    return route.abort()
            route.continue_()

        fresh.route(re.compile("/(vw|us|eu)/api/"), guard)
        fresh.goto(url + "#/item/" + cid)
        fresh.locator("flat-unlock input[name=password]").fill(master)
        click(fresh, "Unlock")
        fresh.locator("[aria-label='Show expiry']").wait_for()
        fresh.evaluate("window.core = document.querySelector('flat-app').core; void 0")
        check(fresh.evaluate("""async ([ids,names])=>{
          await core.sync();
          return !core.hasCardCheck() && !core.lastSecondPasswordChange() &&
            ids.every((id,i)=>names[i].endsWith('(test)') && core.items().some(c=>
              c.id===id && c.name===names[i] && c.type==='card' && !c.organizationName));
        }""", [ids,names]), "fresh account or test IDs")
        visit(fresh, "settings", "flat-settings")
        change = fresh.get_by_role("button", name="Change", exact=True)
        help_text = fresh.locator("flat-settings .hint").inner_text()
        check(change.is_disabled() and all(t in help_text for t in
              ["locked card", "second password", "expiry", "That's right"]), "settings gate")
        visit(fresh, "edit/" + cid, ".fld.locked")
        lock = fresh.locator("form.edit .sw").first
        check(change.is_disabled() and lock.is_checked() and lock.is_disabled() and
              help_text in fresh.locator("form.edit").inner_text(), "edit gate")
        for label in ("Number", "Security code", "Month", "Year"):
            check(not fresh.get_by_label(label, exact=True).count(), "secret input visible")
        check(not writes, "unexpected fresh write")
        fresh.get_by_label("Cardholder name", exact=True).fill("Sample (test)")
        click(fresh, "Save")
        fresh.locator("[aria-label='Show expiry']").wait_for()
        check(fresh.evaluate("""async id=>{
          await core.sync();
          return !core.hasCardCheck() && (await core.item(id)).card.cardholderName==='Sample (test)';
        }""", cid), "metadata failed")
        report("Fresh WebKit disabled change, protected edits and lock switch with instructions; metadata saved")
        click(fresh, "Show expiry")
        submit(fresh, pw)
        fresh.get_by_text("That's right", exact=True).wait_for()
        check(fresh.evaluate("()=>!core.hasCardCheck()"), "unconfirmed check saved")
        check("07 / 2032" in fresh.locator("flat-item-view").inner_text(), "bad preview")
        click(fresh, "That's right")
        fresh.wait_for_function("()=>core.hasCardCheck()")
        visit(fresh, "edit/" + cid, ".fld.locked")
        check(change.is_enabled() and lock.is_enabled(), "edits still disabled")
        verify_change_and_undo(fresh, ids, pw, writes)
        fresh.evaluate("()=>core.forgetSecondPassword()")
        check(not errors, "fresh browser errors")
        visit(fresh, "settings", "flat-settings")
        visit(fresh, "item/" + cid, "[aria-label='Show number']")
        click(fresh, "Show number")
        submit(fresh, secrets.token_urlsafe(10), wrong=True)
        click(fresh, "Cancel")
        fresh.evaluate("()=>core.logout()")
        check(fresh.evaluate("""async()=> {
          const db = await core.store.open();
          return await new Promise(ok=> {
            const req=db.transaction('kv').objectStore('kv').getAllKeys();
            req.onsuccess=()=>ok(!req.result.some(k=>k.startsWith('cardLocks:')));
          });
        }"""), "check persisted after logout")
        report("Fresh WebKit profile confirmed, rejected wrong password, cleared IndexedDB on logout")
    finally:
        ctx.close()


def verify_change_and_undo(page, ids, pw, writes):
    new_pw = secrets.token_urlsafe(18)
    visit(page, "settings", "flat-settings")
    click(page, "Change")
    page.locator(".prompt-choices").wait_for()
    check(page.evaluate("""async ids=>{
      const boxes = [...document.querySelectorAll('.prompt-choices input')];
      for (const b of boxes) if (b.checked !== ids.includes(b.value)) b.click();
      window.selectedOnly = () => boxes.filter(b=>b.checked).length === ids.length &&
        ids.every(id=>boxes.some(b=>b.checked && b.value===id));
      window.values = async id=>{
        const {number,code,expMonth,expYear} = (await core.decryptOne(id)).card;
        return JSON.stringify([number,code,expMonth,expYear]);
      };
      window.snapshot = async () => Promise.all(ids.map(values));
      window.encrypted = () => JSON.stringify(ids.map(id=>core.cipherRepo.map.get(id)));
      window.before = await snapshot();
      window.rawBefore = encrypted();
      return selectedOnly();
    }""", ids), "selection or snapshot")
    writes.clear()
    submit(page, secrets.token_urlsafe(18), new_pw, new_pw, wrong=True)
    check("Wrong second password" in page.locator(".sheet .err").inner_text(), "wrong rejection")
    check(page.evaluate("""async ()=>{
      await core.sync();
      return selectedOnly() && !core.lastSecondPasswordChange() && rawBefore===encrypted() &&
        JSON.stringify(before)===JSON.stringify(await snapshot());
    }""") and not writes, "wrong password wrote data")
    report("Wrong old password rejected, zero writes, both synced encrypted records and stored values identical")
    submit(page, pw, new_pw, new_pw)
    page.get_by_text("Undo last change", exact=True).wait_for()
    check(page.evaluate("()=>!core.secondPasswordRemembered()"), "change kept key")
    check(page.evaluate("""async ([ids,old,next])=>{
      await core.sync();
      window.opens = async pw=>{
        for (const id of ids) {
          const v = await core.revealCard(id,pw);
          if (!v || v.confirm || v.number!=='4111111111111111' || v.code!=='123' ||
              v.expMonth!=='07' || v.expYear!=='2032') return false;
        }
        return true;
      };
      return core.lastSecondPasswordChange()?.getTime()>0 &&
        (await snapshot()).every((v,i)=>v!==before[i]) &&
        !await core.revealCard(ids[0],old) && await opens(next);
    }""", [ids,pw,new_pw]) and writes == ["PUT"] * len(ids), "change failed")
    report("Changed both selected cards, verified new password and rejected old after sync")
    click(page, "Undo last change")
    submit(page, new_pw, new_pw, wrong=True)
    check(writes == ["PUT"] * len(ids), "wrong previous password wrote data")
    submit(page, new_pw, pw)
    check(page.evaluate("()=>!core.secondPasswordRemembered()"), "undo kept key")
    check(page.evaluate("""async ([id,old,next])=>{
      await core.sync();
      return !core.lastSecondPasswordChange() && JSON.stringify(before)===JSON.stringify(await snapshot())
        && !await core.revealCard(id,next) && await opens(old);
    }""", [ids[0],pw,new_pw]) and writes == ["PUT"] * (2*len(ids)), "undo failed")
    check(not page.get_by_text("Undo last change", exact=True).count(), "undo not consumed")
    report("Undo restored every stored field on both cards, old password revealed both, new password rejected")


def verify_storage(page, cid):
    result = page.evaluate(r"""async id=>{
      await core.sync();
      const v=await core.decryptOne(id), c=v.card;
      const sum=[...c.number].reverse().reduce((a,d,i)=>a+(i%2? (d*2>9?d*2-9:d*2):+d),0);
      return [!v.fields?.length, !v.notes, !v.attachments?.length,
        /^411111\d{6}1111$/.test(c.number), sum%10===0, c.number!=='4111111111111111',
        /^\d{3}$/.test(c.code), c.code!=='123',
        /^(0[1-9]|1[012])$/.test(c.expMonth), /^20[2-5]\d$/.test(c.expYear),
        c.expMonth!=='07'||c.expYear!=='2032',
        core.items().some(i=>i.id===id && i.subtitle==='Visa, *1111' && i.cardLocked)];
    }""", cid)
    if not all(result):
        report("Stored check failures by index " + str([i for i, ok in enumerate(result) if not ok]))
        raise AssertionError()
    report("Synced ordinary fields, Luhn, prefix/suffix, CVV, expiry, no marker and list subtitle passed")


def exercise(page, browser, device, url, master, output, names):
    pw, envelope = vector()
    new_pw = secrets.token_urlsafe(18)
    visit(page, "new/card", "form.edit")
    check(page.locator(".sw").first.is_checked(), "default lock off")
    for label, value in [("Name", names[0]), ("Number", "4111111111111111"), ("Security code", "123"), ("Year", "2032")]:
        page.get_by_label(label, exact=True).first.fill(value)
    page.locator("form.edit .two.tight select").select_option(label="07")
    page.locator("form.edit .two > .fld > select").first.select_option(label="Visa")
    click(page, "Save")
    submit(page, pw, pw)
    page.locator("flat-item-view [aria-label='Show expiry']").wait_for()
    cid = page.evaluate("name=>core.items().find(i=>i.name===name)?.id", names[0])
    check(cid and page.evaluate("()=>core.hasCardCheck()"), "create or check failed")
    report("New card locked by default with two entries")
    verify_storage(page, cid)
    page.locator("flat-item-view [aria-label='Show expiry']").wait_for()
    shots(page, output, "card")
    click(page, "Edit")
    page.locator(".fld.locked").wait_for()
    shots(page, output, "edit")
    remembered = page.evaluate("()=>core.secondPasswordRemembered()")
    click(page, "Change")
    if not remembered:
        submit(page, pw)
    check(page.get_by_label("Year", exact=True).input_value() == "2032", "edit expiry")
    click(page, "Save")
    page.locator("[aria-label='Show expiry']").wait_for()
    report("Locked edit and keep passed")
    click(page, "Forget now")
    # Observe the values passed to WebKit without bypassing its user gesture or clipboard writes.
    page.evaluate("""() => {
      const cb = navigator.clipboard;
      const write = cb.write.bind(cb), writeText = cb.writeText.bind(cb);
      const observe = text => window.copied = ['4111111111111111','123','07 / 2032'].indexOf(text);
      cb.writeText = async text => { await writeText(text); observe(text) };
      cb.write = async items => {
        await write(items);
        observe(await (await items[0].getType('text/plain')).text());
      };
    }""")
    for index, label in enumerate(["number", "security code", "expiry"]):
        visit(page, "settings", "flat-settings")
        visit(page, "item/" + cid, "[aria-label='Show expiry']")
        page.evaluate("window.copied = -1")
        click(page, "Copy " + label)
        if index == 0:
            submit(page, new_pw, wrong=True)
            submit(page, pw)
        page.wait_for_function("i=>window.copied===i", arg=index)
        check(page.evaluate("""()=> {
          const text=document.querySelector('flat-item-view').innerText;
          return ['4111 1111 1111 1111','123','07 / 2032'].every(v=>text.includes(v))
        }"""), "missing reveal")
    report("Native WebKit copy and reveal of all three fields passed, wrong password rejected")
    click(page, "Not locked")
    page.get_by_text("Locked with second password", exact=True).wait_for()
    check(page.evaluate("""async id=>{
      const raw=(await core.decryptOne(id)).card, shown=(await core.item(id)).card;
      return !shown.locked && ['number','code','expMonth','expYear'].every(k=>shown[k]===raw[k]);
    }""", cid), "plain mismatch")
    click(page, "Locked with second password")
    page.locator("[aria-label='Show expiry']").wait_for()
    report("Both device-only switches passed")
    # Seed only the frozen v1 test vector through the SDK. Production has no v1 writer.
    legacy = page.evaluate("""async ([name,value])=>{
      if (!name.endsWith('(test)')) throw Error();
      const v=await core.client.vault().ciphers().create({name, favorite:false, reprompt:0,
        collectionIds:[], type:{card:{brand:'Visa',expMonth:'07',expYear:'2032'}},
        fields:[{type:0,name:'flat:second-password',value}]});
      await core.sync();
      return v.id
    }""", [names[1], envelope])
    visit(page, "item/" + legacy, "[aria-label='Show number']")
    check(page.evaluate("async id=>(await core.item(id)).card.locked.legacy", legacy), "v1 missing")
    click(page, "Show number")
    submit(page, new_pw, wrong=True)
    submit(page, pw)
    page.locator("[aria-label='Hide Number']").wait_for()
    verify_storage(page, legacy)
    check(page.evaluate("""async ([id,pw])=>{
      const v=await core.revealCard(id,pw);
      return v.number==='4111111111111111' && v.code==='123' && v.expYear==='2032';
    }""", [legacy, pw]), "migration failed")
    report("v1 rejected wrong password, converted on first correct unlock and reopened after sync")
    fresh_profile(page, browser, device, url, master, [cid,legacy], names, pw)
    page.evaluate("()=>core.sync()")
    page.evaluate("async id=>{window.beforeChange=await core.decryptOne(id)}", legacy)
    visit(page, "settings", "flat-settings")
    click(page, "Change")
    page.locator(".prompt-choices").wait_for()
    check(page.evaluate("""([id,other])=>{
      const boxes=[...document.querySelectorAll('.prompt-choices input')];
      const items=core.items();
      if(![id,other].every(k=>boxes.some(b=>b.value===k && b.checked))) return false;
      for(const b of boxes){
        if(b.checked!==items.find(i=>i.id===b.value)?.cardLocked) return false;
        if([id,other].includes(b.value)) b.parentNode.dataset.test='1';
        if(b.checked!==(b.value===id)) b.click();
      }
      return true;
    }""", [cid, legacy]), "incorrect defaults")
    shots(page, output, "change")
    submit(page, new_pw, new_pw, new_pw, wrong=True)
    check(page.evaluate("""([id,name])=>{
      const boxes=[...document.querySelectorAll('.prompt-choices input:checked')];
      return boxes.length===1 && boxes[0].value===id &&
        core.items().some(i=>i.id===id && i.name===name && name.endsWith('(test)'));
    }""", [cid, names[0]]), "unsafe selection")
    submit(page, pw, new_pw, new_pw)
    check(page.evaluate("""async ([id,other,old,next])=>{
      const before=window.beforeChange;
      delete window.beforeChange;
      await core.sync();
      const after=await core.decryptOne(other);
      const v=await core.revealCard(id,next);
      return v?.number==='4111111111111111' && v.code==='123' && v.expMonth==='07' &&
        v.expYear==='2032' && !await core.revealCard(id,old) &&
        before.revisionDate===after.revisionDate &&
        JSON.stringify(before.card)===JSON.stringify(after.card) &&
        JSON.stringify(after.card)!==JSON.stringify((await core.decryptOne(id)).card);
    }""", [cid, legacy, pw, new_pw]), "selective change")
    report("Change rejected wrong password and updated only the checked card")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("server", choices=["vw", "us"])
    ap.add_argument("output", type=Path)
    ap.add_argument("--account", type=Path)
    args = ap.parse_args()
    if args.server == "vw":
        email, master = "yuzekeys@gmail.com", os.environ["BW_TEST_PW"]
    else:
        account = json.loads(args.account.read_text(encoding="utf-8-sig"))
        email, master = account["email"], account["master_password"]
    args.output.mkdir(parents=True, exist_ok=True)
    prefix = secrets.token_hex(4)
    names = [f"{label} {prefix} (test)" for label in ["Travel Visa", "Backup Visa"]]
    with subprocess.Popen(["node", str(APP / "build.mjs"), "--serve", "--port=0"], cwd=APP,
                          stdout=subprocess.PIPE, text=True, encoding="utf8") as proc:
        try:
            url = next(re.search(r"http://127\.0\.0\.1:\d+/", line)[0]
                       for line in proc.stdout if "flat-web dev server:" in line)
            with sync_playwright() as p:
                browser = p.webkit.launch()
                device = p.devices["iPhone 15"]
                page = browser.new_page(**device)
                page.set_default_timeout(30000)
                errors = []
                page.on("pageerror", lambda e: errors.append(e.name))
                sign_in(page, url, args, email, master)
                try:
                    exercise(page, browser, device, url, master, args.output, names)
                    check(not errors, "browser errors")
                finally:
                    cleanup(page, names)
                    report("Verified cleanup after sync")
                    browser.close()
        finally:
            proc.terminate()
            proc.wait(timeout=10)


if __name__ == "__main__":
    try:
        main()
        report("PASS")
    except Exception as error:
        # Playwright exceptions can include input values, URLs and vault text.
        print("FAIL", type(error).__name__, [f.lineno for f in traceback.extract_tb(error.__traceback__)
                                             if f.filename == __file__], flush=True)
        sys.exit(1)

