"""
End-to-end check of the PWA core against real servers, through dev-server.mjs.

usage:
  py -3 apps/flat-web/test/core/run_harness.py vw [--browser webkit|chromium]
  py -3 apps/flat-web/test/core/run_harness.py us [--browser webkit|chromium] --account <account.json>

Build the harness first: node apps/flat-web/test/core/build-harness.mjs
Credentials: vw reads BW_TEST_PW; us reads the
official test account JSON (email, master_password) and, for a new-device code, runs the
mailbox.py next to it. Only items whose names end in "(test)" are created, changed or deleted.
The browser context is temporary. Only check results and timings are printed.
"""
import argparse
import json
import os
import re
import secrets
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
APP = HERE.parent.parent
SECOND_PW = secrets.token_urlsafe(18)
SECOND_PW_2 = secrets.token_urlsafe(18)

results = []


def step(name, fn):
    t = time.perf_counter()
    try:
        value = fn()
        ms = (time.perf_counter() - t) * 1000
        results.append((name, True, ms, ""))
        print(f"  ok   {name}  ({ms:.0f} ms)", flush=True)
        return value
    except Exception as e:  # Do not expose Playwright argument values or server responses.
        ms = (time.perf_counter() - t) * 1000
        msg = str(e) if isinstance(e, AssertionError) else type(e).__name__
        if "evaluate" in str(e):
            msg = next((kind for kind in ("Offline", "ServerError", "SecondPasswordWrong", "NotEditable",
                       "SessionExpired", "TypeError", "RuntimeError") if kind in str(e)), "page error")
        results.append((name, False, ms, msg))
        print(f"  FAIL {name}  ({ms:.0f} ms): {msg}", flush=True)
        raise


def check(cond, what):
    if not cond:
        raise AssertionError(what)


def start_server():
    proc = subprocess.Popen(
        ["node", str(APP / "dev-server.mjs"), "--dir", str(HERE / "out"), "--port", "0", "--csp"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8",
    )
    line = proc.stdout.readline()
    m = re.search(r"http://127\.0\.0\.1:\d+/", line)
    if not m:
        proc.kill()
        proc.wait()
        sys.exit("dev server did not start")
    return proc, m.group(0)


def ev(page, js, arg=None):
    return page.evaluate(js, arg)


def new_device_code(mailbox, since):
    """Polls the mail.tm box for a Bitwarden new-device mail newer than `since` and returns its code."""
    for _ in range(30):
        out = subprocess.run([sys.executable, "-I", str(mailbox), "list"], capture_output=True, text=True, timeout=45, errors="replace").stdout
        for line in out.splitlines():
            parts = [p.strip() for p in line.split("|")]
            if len(parts) < 4 or not parts[1].lower().endswith("@bitwarden.com") or "verif" not in parts[2].lower():
                continue
            created = datetime.fromisoformat(parts[3]).timestamp()
            if created < since - 5:
                continue
            body = subprocess.run([sys.executable, "-I", str(mailbox), "read", parts[0].split()[0]],
                                  capture_output=True, text=True, timeout=45, errors="replace").stdout
            m = re.search(r"\b(\d{6})\b", body)
            if m:
                return m.group(1)
        time.sleep(4)
    raise RuntimeError("no new-device code arrived")


def login(page, server, email, password, mailbox=None):
    since = time.time()
    r = ev(page, "([s, e, p]) => core.login(s, e, p)", [server, email, password])
    print(f"    login result: {r.get('kind')}", flush=True)
    if r["kind"] == "newDeviceCode":
        check(mailbox is not None, "new-device code asked and no mailbox")
        code = new_device_code(mailbox, since)
        r = ev(page, "(c) => core.submitNewDeviceCode(c)", code)
        print(f"    new-device result: {r.get('kind')}", flush=True)
    check(r["kind"] == "ok", "login not completed")


def open_page(ctx, url):
    page = ctx.new_page()
    page.goto(url + "harness.html")
    page.wait_for_function("() => window.core != null")
    return page


SUMMARY_JS = """() => {
  const items = core.items();
  return {
    count: items.length,
    test: items.filter(i => i.name.endsWith('(test)')).map(i => ({ id: i.id })),
    withTotp: items.filter(i => i.hasTotp && !i.deleted).map(i => i.id),
  };
}"""


def run_card_flow(page, prefix, quick):
    """Create a locked card, reveal, keep/re-lock edits, change the second password and back, delete."""
    has_second = ev(page, "() => core.hasCardCheck() && core.hasSecondPassword()")
    name = f"{prefix} card (test)"
    draft = {"id": None, "type": "card", "name": name, "notes": None, "favorite": False, "folderId": None,
             "fields": [{"name": "note", "value": "plain", "type": 0}], "login": None, "identity": None,
             "card": {"cardholderName": "Test Holder", "brand": "Visa", "expMonth": "12", "expYear": "2031",
                      "number": "4111111111111111", "code": "123",
                      "lock": {"mode": "lock", "secondPassword": SECOND_PW, "newSecondPassword": not has_second}}}
    card_id = step("card: create locked", lambda: ev(page, "(d) => core.save(d)", draft))

    step("card: read back from server", lambda: ev(page, "() => core.sync()"))

    def list_shows_lock():
        s = ev(page, "(id) => core.items().find(i => i.id === id)", card_id)
        check(s["cardLocked"] and s["subtitle"] == "Visa, *1111", "missing last four or lock")
    step("card: list shows last four and locked", list_shows_lock)

    def detail_hides():
        d = ev(page, "(id) => core.item(id)", card_id)
        check(all(d["card"][key] is None for key in ("number","code","expMonth","expYear")), "secrets exposed")
        check(d["card"]["locked"] == {"last4": "1111", "legacy": False}, "missing lock")
        check([f["name"] for f in d["fields"]] == ["note"], "envelope listed as a custom field")
    step("card: detail hides number/CVV, no envelope field", detail_hides)

    step("card: reveal with wrong second password -> null",
         lambda: check(ev(page, "([id, p]) => core.revealCard(id, p)", [card_id, "wrong password"]) is None, "revealed"))

    def reveal_ok(expect_number="4111111111111111", pw=SECOND_PW):
        def f():
            ok = ev(page, "async ([id, p, n]) => { const r = await core.revealCard(id, p); return r != null && r.number === n && r.code === '123' && r.expMonth === '12' && r.expYear === '2031'; }",
                    [card_id, pw, expect_number])
            check(ok, "reveal did not return the values")
        return f
    reveal_times = []
    for i in range(3):
        t = time.perf_counter()
        step(f"card: reveal #{i + 1}", reveal_ok())
        reveal_times.append((time.perf_counter() - t) * 1000)
    step("card: checkSecondPassword ok/wrong", lambda: check(
        ev(page, "async (p) => [await core.checkSecondPassword(p), await core.checkSecondPassword('nope nope')]", SECOND_PW) == ["ok", "wrong"], "check"))

    def server_double():
        safe = ev(page, """async ([id, pw]) => {
          const db = await new Promise((ok, no) => {
            const o = indexedDB.open('flat-web');
            o.onsuccess = () => ok(o.result);
            o.onerror = () => no(o.error);
          });
          const v = await new Promise((ok, no) => {
            const r = db.transaction('kv').objectStore('kv').get('vault');
            r.onsuccess = () => ok(r.result);
            r.onerror = () => no(r.error);
          });
          db.close();
          const c = v.ciphers.find(c => c.id === id);
          const raw = JSON.stringify(c);
          if ([pw, '4111111111111111', 'Test Holder', 'flat:second-password'].some(s => raw.includes(s))) return false;
          // The SDK can seal everything into one data blob or encrypt each field separately.
          if (c.data && !c.name && !c.fields?.length) return typeof c.data === 'string' && c.data.length > 100;
          return ['number','code','expMonth','expYear'].every(k => /^[27][.]/.test(c.card?.[k]))
            && c.fields?.length === 1 && c.fields.every(f =>
            [f.name,f.value].every(x => typeof x === 'string' && /^[27][.]/.test(x)));
        }""", [card_id, SECOND_PW])
        check(safe, "unexpected stored card format")
    step("card: encrypted snapshot after fresh sync", server_double)
    if quick:
        return reveal_times

    def edit_keep():
        d = ev(page, "(id) => core.item(id)", card_id)
        draft2 = {"id": card_id, "type": "card", "name": name, "notes": "edited", "favorite": True, "folderId": None,
                  "fields": d["fields"], "login": None, "identity": None,
                  "card": {**{k: d["card"][k] for k in ("cardholderName", "brand", "expMonth", "expYear", "number", "code")},
                           "lock": {"mode": "keep"}}}
        ev(page, "(d) => core.save(d)", draft2)
        reveal_ok()()
        check(ev(page, "(id) => core.item(id)", card_id)["notes"] == "edited", "note not saved")
    step("card: edit with lock kept, still reveals", edit_keep)

    def relock():
        d = ev(page, "(id) => core.item(id)", card_id)
        draft2 = {"id": card_id, "type": "card", "name": name, "notes": d["notes"], "favorite": True, "folderId": None,
                  "fields": d["fields"], "login": None, "identity": None,
                  "card": {"cardholderName": "Test Holder", "brand": "Visa", "expMonth": "12", "expYear": "2031",
                           "number": "5555555555554444", "code": "123",
                           "lock": {"mode": "lock", "secondPassword": SECOND_PW}}}
        ev(page, "(d) => core.save(d)", draft2)
        reveal_ok("5555555555554444")()
        s = ev(page, "(id) => core.items().find(i => i.id === id)", card_id)
        check(s["subtitle"] == "Visa, *4444", "incorrect subtitle")
    step("card: re-lock with a new number", relock)

    def wrong_lock():
        d = ev(page, "(id) => core.item(id)", card_id)
        draft2 = {"id": card_id, "type": "card", "name": name, "notes": d["notes"], "favorite": True, "folderId": None,
                  "fields": d["fields"], "login": None, "identity": None,
                  "card": {"cardholderName": "x", "brand": "Visa", "expMonth": "12", "expYear": "2031",
                           "number": "4000000000000002", "code": "1",
                           "lock": {"mode": "lock", "secondPassword": "not the password"}}}
        name_err = ev(page, "async (d) => { try { await core.save(d); return 'saved'; } catch (e) { return e.name; } }", draft2)
        check(name_err == "SecondPasswordWrong", f"got {name_err}")
    step("card: save with wrong second password -> SecondPasswordWrong", wrong_lock)

    def change_and_back():
        check(ev(page, "(id) => core.items().some(i => i.cardLocked && i.id === id && i.name.endsWith('(test)'))", card_id), "unrelated lock present")
        r = ev(page, "([a, b, id]) => core.changeSecondPassword(a, b, [id])", [SECOND_PW, SECOND_PW_2, card_id])
        print(f"    change -> {r}", flush=True)
        check(r == {"changed": 1, "failed": 0}, f"changed {r}")
        ev(page, "() => core.sync()")
        reveal_ok("5555555555554444", SECOND_PW_2)()
        check(ev(page, "([id, p]) => core.revealCard(id, p)", [card_id, SECOND_PW]) is None, "old password still works")
        r2 = ev(page, "([a, b, id]) => core.changeSecondPassword(a, b, [id])", [SECOND_PW_2, SECOND_PW, card_id])
        print(f"    change back -> {r2}", flush=True)
        check(r2 == r, f"changed back {r2}")
        ev(page, "() => core.sync()")
        reveal_ok("5555555555554444")()
    step("card: change second password and back", change_and_back)

    def unlock_card():
        d = ev(page, "(id) => core.item(id)", card_id)
        draft2 = {"id": card_id, "type": "card", "name": name, "notes": d["notes"], "favorite": True, "folderId": None,
                  "fields": d["fields"], "login": None, "identity": None,
                  "card": {"cardholderName": "Test Holder", "brand": "Visa", "expMonth": "12", "expYear": "2031",
                           "number": None, "code": None, "lock": {"mode": "unlock", "secondPassword": SECOND_PW}}}
        ev(page, "(d) => core.save(d)", draft2)
        ok = ev(page, "async (id) => { const d = await core.item(id); return d.card.locked === null && d.card.number === '5555555555554444' && d.card.code === '123' && d.fields.length === 1; }", card_id)
        check(ok, "card not back to plain values")
    step("card: turn lock off restores plain number/CVV", unlock_card)

    step("card: trash", lambda: (ev(page, "(id) => core.trash(id)", card_id),
                                 check(ev(page, "(id) => core.items().find(i => i.id === id).deleted", card_id), "not deleted")))
    step("card: restore", lambda: (ev(page, "(id) => core.restore(id)", card_id),
                                   check(not ev(page, "(id) => core.items().find(i => i.id === id).deleted", card_id), "still deleted")))
    step("card: delete permanently", lambda: (ev(page, "(id) => core.trash(id)", card_id),
                                              ev(page, "(id) => core.deletePermanently(id)", card_id),
                                              check(ev(page, "(id) => core.items().some(i => i.id === id)", card_id) is False, "still listed")))
    return reveal_times


def run_login_flow(page, prefix):
    name = f"{prefix} login (test)"
    draft = {"id": None, "type": "login", "name": name, "notes": "n", "favorite": False, "folderId": None,
             "fields": [{"name": "pin", "value": "0000", "type": 1}, {"name": "flag", "value": "true", "type": 2}],
             "login": {"username": "someone@example.com", "password": "first-pass", "totp": "JBSWY3DPEHPK3PXP",
                       "uris": [{"uri": "https://example.com/login", "match": None}]},
             "card": None, "identity": None}
    lid = step("login item: create", lambda: ev(page, "(d) => core.save(d)", draft))

    def listed():
        s = ev(page, "(id) => core.items().find(i => i.id === id)", lid)
        check(s and s["type"] == "login" and s["hasTotp"] and s["subtitle"] == "someone@example.com", "incorrect login summary")
        check(s["iconUrl"] and "/icons/example.com/icon.png" in s["iconUrl"], "incorrect icon URL")
    step("login item: listed with subtitle, TOTP flag, proxied icon", listed)
    step("login item: TOTP code", lambda: check(
        re.fullmatch(r"\d{6}", (ev(page, "(id) => core.totp(id)", lid) or {}).get("code", "")) is not None, "no code"))

    def edit():
        d = ev(page, "(id) => core.item(id)", lid)
        d2 = {"id": lid, "type": "login", "name": name, "notes": "n2", "favorite": True, "folderId": None,
              "fields": d["fields"], "login": {**{k: d["login"][k] for k in ("username", "totp", "uris")}, "password": "second-pass"},
              "card": None, "identity": None}
        ev(page, "(d) => core.save(d)", d2)
        ok = ev(page, "async (id) => { const d = await core.item(id); return d.login.password === 'second-pass' && d.passwordHistory.length === 1 && d.passwordHistory[0].password === 'first-pass' && d.favorite && d.fields.length === 2; }", lid)
        check(ok, "edit not applied")
    step("login item: edit password (history kept)", edit)
    step("login item: trash", lambda: (ev(page, "(id) => core.trash(id)", lid),
                                       check(ev(page, "(id) => core.items().find(i => i.id === id).deleted", lid), "not deleted")))
    step("login item: restore", lambda: (ev(page, "(id) => core.restore(id)", lid),
                                         check(not ev(page, "(id) => core.items().find(i => i.id === id).deleted", lid), "still deleted")))
    step("login item: trash + delete permanently", lambda: (ev(page, "(id) => core.trash(id)", lid),
                                                           ev(page, "(id) => core.deletePermanently(id)", lid)))
    step("login item: gone after a fresh sync", lambda: (ev(page, "() => core.sync()"),
                                                        check(not ev(page, "(id) => core.items().some(i => i.id === id)", lid), "still on server")))


def cleanup(page, names):
    clean = ev(page, """async names => {
      const ours = () => core.items().filter(i => names.includes(i.name) && i.name.endsWith('(test)') && !i.organizationName);
      await core.sync();
      for (const item of ours()) {
        if (!item.deleted) await core.trash(item.id);
        await core.deletePermanently(item.id);
      }
      await core.sync();
      return !ours().length;
    }""", names)
    check(clean, "test items remain")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("server", choices=["vw", "us"])
    ap.add_argument("--browser", default="webkit", choices=["webkit", "chromium"])
    ap.add_argument("--account", help="official test account JSON (us)")
    ap.add_argument("--quick", action="store_true", help="sync + list + locked card only")
    a = ap.parse_args()

    if a.server == "vw":
        email = "yuzekeys@gmail.com"
        password = os.environ.get("BW_TEST_PW")
        mailbox = None
        if not password:
            sys.exit("set BW_TEST_PW")
    else:
        a.quick = True
        acct = json.loads(Path(a.account).read_text())
        email, password = acct["email"], acct["master_password"]
        mailbox = Path(a.account).with_name("mailbox.py")

    proc, url = start_server()
    print(f"dev server {url}, {a.browser}, server {a.server}", flush=True)
    timings = {}
    try:
        with sync_playwright() as p:
            bt = getattr(p, a.browser)
            browser = bt.launch(headless=True)
            ctx = browser.new_context()
            page = open_page(ctx, url)
            step("start (loads SDK)", lambda: ev(page, "() => core.start()"))
            state = ev(page, "() => core.state()")
            print(f"    state after start: {state['status']}", flush=True)
            check(state["status"] == "loggedOut", "expected a fresh browser context")
            step("login (+ sync + unlock)", lambda: login(page, a.server, email, password, mailbox))
            check(ev(page, "([s,e]) => core.state().server===s && core.state().email===e", [a.server,email]), "account mismatch")
            step("sync", lambda: ev(page, "() => core.sync()"))
            summary = step("list", lambda: ev(page, SUMMARY_JS))
            step("wrong master password -> false",
                 lambda: check(ev(page, "() => { core.lock(); return core.unlock('definitely wrong'); }") is False, "accepted"))
            unlock_ms = []
            for i in range(3):
                t = time.perf_counter()
                step(f"unlock #{i + 1}", lambda: check(ev(page, "(p) => { core.lock(); return core.unlock(p); }", password), "false"))
                unlock_ms.append((time.perf_counter() - t) * 1000)
            timings["unlock_ms"] = unlock_ms
            step("verifyMasterPassword right/wrong", lambda: check(
                ev(page, "async (p) => [await core.verifyMasterPassword(p), await core.verifyMasterPassword('x')]", password) == [True, False], "verify"))
            step("generatePassword", lambda: check(len(ev(page, "() => core.generatePassword({length: 20, uppercase: true, lowercase: true, numbers: true, special: false})")) == 20, "length"))

            # Offline: reload (the page itself needs the network without the service worker), load the
            # SDK, then cut the network and unlock from the saved vault.
            def offline_unlock():
                page.reload()
                page.wait_for_function("() => window.core != null")
                ev(page, "() => core.start()")
                check(ev(page, "() => core.state().status") == "locked", "not locked after reload")
                ctx.set_offline(True)
                try:
                    t = time.perf_counter()
                    check(ev(page, "(p) => core.unlock(p)", password), "offline unlock false")
                    timings["offline_unlock_ms"] = (time.perf_counter() - t) * 1000
                    n = ev(page, "() => core.items().length")
                    check(n == summary["count"], f"offline list {n} != {summary['count']}")
                    err = ev(page, "async () => { try { await core.sync(); return 'synced'; } catch (e) { return e.name; } }")
                    check(err == "Offline", f"offline sync gave {err}")
                finally:
                    ctx.set_offline(False)
            step("reload, unlock offline from the saved vault, list", offline_unlock)

            step("online sync after reload", lambda: ev(page, "() => core.sync()"))
            if summary and summary["test"]:
                tid = summary["test"][0]["id"]
                step("read one '(test)' item", lambda: check(ev(page, "async (id) => { const d = await core.item(id); return d.id === id && typeof d.name === 'string'; }", tid), "read"))
            if summary and summary["withTotp"]:
                step("TOTP of an existing item", lambda: check(re.fullmatch(r"\d{6,8}", ev(page, "(id) => core.totp(id)", summary["withTotp"][0])["code"]) is not None, "code"))
            prefix = "flatweb " + secrets.token_hex(10)
            names = [prefix + " login (test)", prefix + " card (test)"]
            try:
                if not a.quick:
                    run_login_flow(page, prefix)
                timings["reveal_ms"] = run_card_flow(page, prefix, a.quick)
            finally:
                step("cleanup and fresh sync", lambda: cleanup(page, names))
            step("logout", lambda: ev(page, "() => core.logout()"))
            ctx.close()
            browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
    print("\ntimings:", json.dumps({k: [round(x) for x in v] if isinstance(v, list) else round(v) for k, v in timings.items()}))
    failed = [r for r in results if not r[1]]
    print(f"{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.exit(f"Harness stopped ({type(exc).__name__})")
