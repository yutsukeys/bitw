"""Local Playwright checks using real SDK crypto and intercepted network requests.

Run after building the harness with py -3 apps/flat-web/test/core/test_local.py.
"""
import base64
import json
import secrets
import time
import uuid
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright

from run_harness import check, ev, open_page, start_server, step


def local_checks(page):
    email = "fixture@example.invalid"
    password = secrets.token_urlsafe(24)
    user_id = str(uuid.uuid4())
    keys = ev(page, "([e,p]) => fixture(e,p)", [email, password])
    claims = {"sub": user_id, "exp": int(time.time()) + 3600, "client_id": "web"}
    token = "stub." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode() + ".stub"
    refresh = secrets.token_urlsafe()
    remember = secrets.token_urlsafe()
    device = None
    challenge = "new"
    events = []
    folders = []

    def intercept(route):
        nonlocal device
        request = route.request
        path = urlsplit(request.url).path
        headers = request.headers
        if not device:
            device = headers.get("device-identifier")
        check(device and headers.get("device-identifier") == device, "unstable device identifier")
        check(headers.get("bitwarden-client-name") == "web" and
              headers.get("bitwarden-client-version") == "2026.11.1" and
              headers.get("device-type") == "17", "missing client headers")
        check(password not in (request.post_data or ""), "plaintext master password sent")
        if path == "/eu/identity/accounts/prelogin/password":
            return route.fulfill(status=404)
        if path == "/eu/identity/accounts/prelogin":
            return route.fulfill(json={"Kdf": 0, "KdfIterations": 600000})
        if path == "/eu/identity/connect/token":
            form = parse_qs(request.post_data)
            if form["grant_type"] == ["refresh_token"]:
                check(form["refresh_token"] == [refresh], "refresh mismatch")
                events.append("refresh")
                return route.fulfill(json={"access_token": token, "refresh_token": secrets.token_urlsafe()})
            check(form["deviceIdentifier"] == [device], "wrong device in form")
            if challenge == "new":
                if "newDeviceOtp" not in form:
                    return route.fulfill(status=400, json={
                        "ErrorModel": {"Message": "new device verification required"}})
                check(form["newDeviceOtp"] == ["123456"], "new device OTP missing")
            elif challenge == "remember":
                check(form["twoFactorProvider"] == ["5"] and form["twoFactorToken"] == [remember],
                      "remember token missing")
            elif "twoFactorToken" not in form:
                return route.fulfill(status=400, json={
                    "TwoFactorProviders2": {"0": None, "1": {"Email": "hint"}}})
            else:
                check(form["twoFactorProvider"] == [challenge] and form["twoFactorToken"] == ["123456"],
                      "two factor form mismatch")
            body = {**keys, "access_token": token, "refresh_token": refresh}
            if form.get("twoFactorRemember") == ["1"]:
                body["TwoFactorToken"] = remember
            return route.fulfill(json=body)
        if path in ("/eu/api/accounts/resend-new-device-otp", "/eu/api/two-factor/send-email-login"):
            check(json.loads(request.post_data)["masterPasswordHash"], "missing authentication hash")
            events.append(path.split("/")[-1])
            return route.fulfill(status=204)
        check(headers.get("authorization") == "Bearer " + token, "bearer missing")
        if path == "/eu/api/sync":
            check("no-store" in headers["cache-control"], "caching sync")
            if challenge == "refresh" and "refresh" not in events:
                return route.fulfill(status=401)
            if challenge == "broken":
                return route.fulfill(status=200, body="invalid")
            return route.fulfill(json={"profile": {"id": user_id}, "ciphers": [], "folders": folders})
        if path == "/eu/api/folders":
            field = json.loads(request.post_data)["name"]
            check(field.startswith("2."), "folder sent in plaintext")
            folders.append({"id": str(uuid.uuid4()), "name": field,
                            "revisionDate": "2026-01-01T00:00:00Z", "object": "folder"})
            return route.fulfill(json=folders[-1])
        route.abort()
        raise AssertionError("unexpected request")

    page.route("**/eu/**", intercept)

    def login():
        return ev(page, "([e,p]) => core.login('eu',e,p)", [email, password])

    def new_device():
        check(login()["kind"] == "newDeviceCode", "expected new-device challenge")
        ev(page, "() => core.resendNewDeviceCode()")
        check("resend-new-device-otp" in events, "resend missing")
        check(ev(page, "() => core.submitNewDeviceCode('123 456')")["kind"] == "ok", "OTP rejected")
    step("legacy prelogin, new device OTP and resend", new_device)

    challenge = "refresh"
    ev(page, "() => core.sync()")
    check(events.count("refresh") == 1, "401 retry failed")
    step("folder creation and sync", lambda: check(ev(page, """async () => {
        const folder = await core.createFolder('Folder (test)');
        await core.sync();
        return core.folders().some(f => f.id === folder.id && f.name === 'Folder (test)');
    }"""), "folder missing"))
    challenge = "broken"
    step("malformed sync leaves snapshot intact", lambda: check(ev(page, """async () => {
        try { await core.sync(); } catch (e) { return e.name === 'ServerError' && core.folders().length === 1; }
    }"""), "unexpected sync success"))

    def lock_race():
        ok = ev(page, """async p => {
          core.lock();
          const attempt = core.unlock(p);
          core.lock();
          return !await attempt && core.state().status === 'locked' && !core.folders().length;
        }""", password)
        check(ok, "unlock survived a lock")
    step("lock during unlock", lock_race)

    for challenge, method in [("0", "authenticator"), ("1", "email")]:
        ev(page, "() => core.logout()")
        result = login()
        check(result["kind"] == "twoFactor" and result["methods"] == ["authenticator", "email"],
              "two factor choices missing")
        if method == "email":
            ev(page, "() => core.sendTwoFactorEmail()")
            check("send-email-login" in events, "missing email request")
        step(method + " challenge", lambda: check(ev(page,
             "m => core.submitTwoFactor(m, '123 456', m === 'email')", method)["kind"] == "ok",
             "two factor rejected"))
    ev(page, "() => core.logout()")
    challenge = "remember"
    step("remembered two factor", lambda: check(login()["kind"] == "ok", "remember failed"))
    page.reload()
    ev(page, "() => core.start()")
    check(ev(page, "(pw) => core.unlock(pw)", password), "reload unlock failed")
    step("refresh on first sync after reload", lambda: ev(page, "() => core.sync()"))
    check(events.count("refresh") == 2, "missing refresh after reload")
    step("immediate background lock", lambda: check(ev(page, """async () => {
        if (core.settings().autoLockMinutes !== 5) return false;
        await core.updateSettings({autoLockMinutes: 0});
        Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.visibilityState;
        return core.state().status === 'locked' && core.folders().length === 0;
    }"""), "background lock failed"))
    ev(page, "() => core.logout()")
    page.reload()
    ev(page, "() => core.start()")
    check(ev(page, "() => core.state().status === 'loggedOut' && !core.lastSync()"), "logout failed")


if __name__ == "__main__":
    proc, url = start_server()
    try:
        with sync_playwright() as p:
            for engine in (p.chromium, p.webkit):
                browser = engine.launch()
                page = open_page(browser.new_context(), url)
                ev(page, "() => core.start()")
                local_checks(page)
                print(engine.name, "local checks passed")
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
