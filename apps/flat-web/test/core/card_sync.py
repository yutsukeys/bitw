"""Live cross-device check. Set BW_TEST_PW and run py -3 apps/flat-web/test/core/card_sync.py.

Use isolated Chromium and iPhone WebKit profiles. Only the two random test cards
created here may be rewritten. Keep page contents and Playwright errors private.
"""
import os
import re
import secrets
import subprocess
import sys
import traceback
from types import SimpleNamespace
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from card_webkit import click, report, sign_in, submit, visit
from run_harness import APP, check, cleanup


def confirm(page, cid, pw, year, stale):
    visit(page, "item/" + cid, "[aria-label='Show expiry']")
    click(page, "Show expiry")
    submit(page, pw)
    page.get_by_text("That's right", exact=True).wait_for()
    check(page.evaluate("""([year,stale]) => {
      const view = document.querySelector('flat-item-view');
      return !core.hasCardCheck() && core.cardCheckStale() === stale &&
        view.innerText.includes('another device') === stale &&
        view.innerText.includes('07 / ' + year) && view.card.number === '4111111111111111'
        && view.card.code === '123';
    }""", [year, stale]), "preview")
    click(page, "That's right")
    page.wait_for_function("()=>core.hasCardCheck() && !core.cardCheckStale()")


def blocked(page, cid, old, new, writes):
    before = len(writes)
    visit(page, "settings", "flat-settings")
    change = page.get_by_role("button", name="Change", exact=True)
    check(change.is_disabled(), "settings gate")
    visit(page, "edit/" + cid, ".fld.locked")
    check(change.is_disabled() and page.locator("form.edit .sw").first.is_disabled(), "edit gate")
    check(page.evaluate("""async ([id,old,next]) => {
      const denied = async fn => {
        try { await fn(); return false; } catch(e) { return e.name==='SecondPasswordUnconfirmed'; }
      };
      if (!core.cardCheckStale() || core.hasCardCheck() || core.secondPasswordRemembered()) return false;
      for (const pw of [old,next]) {
        if (!await denied(()=>core.changeSecondPassword(pw,next,[id]))) return false;
        const item = await core.item(id);
        for (const mode of ['lock','unlock']) {
          const lock = {mode,secondPassword:pw};
          if (!await denied(()=>core.save({...item,card:{...item.card,lock}}))) return false;
        }
        if (!(await core.revealCard(id,pw))?.confirm) return false;
      }
      return !core.hasCardCheck();
    }""", [cid, old, new]), "stale core")
    check(len(writes) == before, "stale write")
    report("WebKit required confirmation for both previews, disabled protected controls and sent zero writes")


def exercise(a, b, names, ids, writes, old, new):
    ids.extend(a.evaluate("""async ([names,pw])=>{
      const ids=[];
      for (const name of names) {
        const card = {number:'4111111111111111',code:'123',expMonth:'07',expYear:'2032',
          lock:{mode:'lock',secondPassword:pw,newSecondPassword:true}};
        ids.push(await core.save({type:'card',name,fields:[],favorite:false,card}));
      }
      await core.sync();
      return ids;
    }""", [names, old]))
    for page in [a, b]:
        check(page.evaluate("""async ([names,ids]) => {
          await core.sync();
          return ids.length===2 && ids.every((id,i)=>core.items().some(c=>c.id===id &&
            c.name===names[i] && c.name.endsWith('(test)') && !c.organizationName && c.type==='card'));
        }""", [names, ids]), "test selection")
    cid = ids[0]
    confirm(b, cid, old, "2032", False)
    report("Both profiles confirmed the original password")
    visit(a, "settings", "flat-settings")
    click(a, "Change")
    a.locator(".prompt-choices").wait_for()
    check(a.evaluate("""ids=>{
      const boxes=[...document.querySelectorAll('.prompt-choices input')];
      for(const box of boxes) if(box.checked !== ids.includes(box.value)) box.click();
      return boxes.filter(b=>b.checked).length===ids.length &&
        ids.every(id=>boxes.some(b=>b.value===id && b.checked));
    }""", ids), "unsafe selection")
    submit(a, old, new, new)
    a.get_by_text("Undo last change", exact=True).wait_for()
    check(a.evaluate("async()=>{await core.sync();return core.hasCardCheck()}"), "local rotation")
    report("Chromium changed the password for both selected cards and kept its check after sync")
    b.evaluate("()=>core.sync()")
    blocked(b, cid, old, new, writes)
    confirm(b, cid, new, "2032", True)
    check(b.evaluate("""async ([ids,old,next])=>{
      await core.sync();
      for(const id of ids){
        const v=await core.revealCard(id,next);
        if(!v || v.confirm || v.number!=='4111111111111111' || v.code!=='123' ||
           v.expMonth!=='07' || v.expYear!=='2032' || await core.revealCard(id,old)) return false;
      }
      return true;
    }""", [ids, old, new]), "new password or rejection")
    click(b, "Forget now")
    visit(b, "edit/" + cid, ".fld.locked")
    click(b, "Change")
    submit(b, old, wrong=True)
    check("Wrong second password" in b.locator(".sheet .err").inner_text(), "wrong password")
    submit(b, new)
    b.get_by_label("Year", exact=True).fill("2033")
    click(b, "Save")
    b.locator("[aria-label='Show expiry']").wait_for()
    check(b.evaluate("""async ([id,pw])=>{
      await core.sync();
      return core.hasCardCheck() && (await core.revealCard(id,pw))?.expYear==='2033';
    }""", [cid, new]), "local edit")
    report("WebKit re-confirmed, opened both cards, rejected the old password and saved a protected edit")
    a.evaluate("()=>core.sync()")
    confirm(a, cid, new, "2033", True)
    check(a.evaluate("""async ([id,pw])=>{
      const item = await core.item(id);
      const values = await core.revealCard(id,pw);
      await core.save({...item,card:{...item.card,...values,expYear:'2034',
        lock:{mode:'lock',secondPassword:pw}}});
      await core.sync();
      return core.hasCardCheck();
    }""", [cid, new]), "second edit")
    b.evaluate("()=>core.sync()")
    blocked(b, cid, old, new, writes)
    confirm(b, cid, new, "2034", True)
    report("An expiry-only edit invalidated the other profile in both directions")


def run(url, p):
    master = os.environ["BW_TEST_PW"]
    old, new = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
    names = [f"PWA sync {secrets.token_hex(10)} (test)" for _ in range(2)]
    ids, writes, errors = [], [], []
    a = p.chromium.launch().new_page(service_workers="block")
    b = p.webkit.launch().new_page(**p.devices["iPhone 15"], service_workers="block")

    def guard(route):
        request = route.request
        if request.method != "GET":
            path = urlsplit(request.url).path
            writes.append(request.method)
            if not (request.method == "POST" and path == "/vw/api/ciphers" and not ids):
                if not any(path in (f"/vw/api/ciphers/{cid}", f"/vw/api/ciphers/{cid}/delete")
                           for cid in ids):
                    errors.append("unexpected write")
                    return route.abort()
        route.continue_()

    for page in [a, b]:
        page.on("pageerror", lambda e: errors.append(e.name))
        page.route("**/vw/api/**", guard)
        sign_in(page, url, SimpleNamespace(server="vw"), "yuzekeys@gmail.com", master)
        check(page.evaluate("names=>!core.items().some(i=>names.includes(i.name))", names), "collision")
    try:
        exercise(a, b, names, ids, writes, old, new)
        check(not errors, "browser error")
    finally:
        try:
            if a.evaluate("()=>!!core.lastSecondPasswordChange()"):
                a.evaluate("()=>core.sync()")
                if a.evaluate("()=>core.cardCheckStale()"):
                    check(a.evaluate("""async ([id,pw])=>{
                      const v = await core.revealCard(id,pw);
                      if(v?.number!=='4111111111111111' || v.code!=='123' ||
                         v.expMonth!=='07' || !['2032','2033','2034'].includes(v.expYear)) return false;
                      await v.confirm();
                      return true;
                    }""", [ids[0], new]), "restore check")
                check(a.evaluate("""async ([ids,old,next])=>{
                  await core.undoLastSecondPasswordChange(next,old);
                  await core.sync();
                  for(const id of ids) {
                    const v = await core.revealCard(id,old);
                    if(!v || v.confirm || v.code!=='123' || v.expYear!=='2032') return false;
                  }
                  return true;
                }""", [ids, old, new]), "restore")
                report("Restored and verified the original password and expiry")
        finally:
            # Cleanup also handles partial creation, before either id was returned.
            a.unroute("**/vw/api/**", guard)
            cleanup(a, names)
            report("Verified cleanup after sync")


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
        print("FAIL", type(error).__name__, [f.lineno for f in traceback.extract_tb(error.__traceback__)
                                             if f.filename == __file__], flush=True)
        sys.exit(1)
