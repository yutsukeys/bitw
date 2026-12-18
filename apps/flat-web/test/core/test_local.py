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


def label_units(page):
    check(ev(page, """() => {
      const context = {cipherType: 1, organizationName: null, iconsUrl: "", locked: false};
      const login = {username: "", hasFido2: true, uris: [{uri: "https://saved.example/path"}],
                     fido2Credentials: [{rpId: "rp.example", userName: null}]};
      const summary = () => summaryFrom({name: "", type: {login}, subtitle: "stale"}, context);
      const detail = () => detailFrom({name: "", type: 1, login}, null, false);
      if (summary().name !== "saved.example" || summary().subtitle ||
          detail().displayName !== "saved.example" || detail().name !== "") return false;
      login.uris = [];
      login.fido2Credentials[0].userName = "casey";
      if (summary().name !== "rp.example" || summary().subtitle !== "casey") return false;
      login.fido2Credentials[0].rpId = "";
      login.username = "pat";
      return summary().name === "Passkey" && summary().subtitle === "pat" &&
             detail().displayName === "Passkey" && detail().login.username === "pat";
    }"""), "list and item labels")


def memory_units(page):
    checks = ev(page, """async () => {
      const result = [core.settings().rememberSecondPassword === 5];
      const clock = Date.now, schedule = window.setTimeout, cancel = window.clearTimeout;
      let now = 0, drops = 0;
      const timers = new Map();
      const memory = new CardKeyMemory(), key = {userId:'fixture'};
      memory.onForget(() => drops++);
      try {
        Date.now = () => now;
        window.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
        window.clearTimeout = fn => timers.delete(fn);
        memory.remember(key, 'check');
        now += 299999;
        result.push(memory.use('check') === key, timers.size === 1);
        now += 299999;
        result.push(memory.peek('check') === key);
        now++;
        [...timers.keys()][0]();
        result.push(drops === 1, !memory.peek('check'), !timers.size);
        for (const minutes of [1, 5, 15]) {
          memory.configure(minutes);
          memory.remember(key, 'check');
          result.push([...timers.values()][0] === minutes * 60000);
          now += minutes * 60000 - 1;
          result.push(!!memory.peek('check'));
          now++;
          result.push(!memory.use('check'), !timers.size); // Suspended timer
        }
        memory.remember(key, 'check');
        now += 60000;
        memory.configure(1);
        result.push(!memory.peek('check'));
        memory.remember(key, 'check');
        now += 60000;
        memory.configure('untilLock');
        result.push(!memory.peek('check'));
        memory.remember(key, 'check');
        now += 86400000;
        result.push(!timers.size, memory.use('check') === key);
        for (const check of [undefined, 'changed']) {
          memory.remember(key, 'check');
          result.push(!memory.peek(check), !memory.use('check'));
        }
        memory.remember(key, 'check');
        memory.configure(0);
        result.push(!memory.peek('check'));
        memory.remember(key, 'check');
        result.push(!memory.peek('check'), !timers.size);
      } finally {
        Date.now = clock;
        window.setTimeout = schedule;
        window.clearTimeout = cancel;
      }
      for (const value of [0,1,5,15,'untilLock',-1,60,null]) {
        await core.updateSettings({rememberSecondPassword:value});
        const expected = [0,1,5,15,'untilLock'].includes(value) ? value : 5;
        result.push(core.settings().rememberSecondPassword === expected,
          (await core.store.get('settings')).rememberSecondPassword === expected);
      }
      return result;
    }""")
    check(all(checks), "memory assertion indexes " + str([i for i, v in enumerate(checks) if not v]))


def card_write_units(page):
    """Exercise the card builder and restore projection without a vault, storage or network."""
    checks = ev(page, """async pw => {
      const original = {number:'4111111111111111',code:'007',expMonth:'04',expYear:'2031'};
      const draft = {...original,cardholderName:'Edited (test)',code:'123'};
      const results = [];
      const lock = {mode:'lock', secondPassword:pw, newSecondPassword:true};
      for (const operation of [lock, {...lock,newSecondPassword:false},
            {mode:'unlock',secondPassword:pw}]) {
        try {
          await buildCard({...draft,lock:operation},original,true,'fixture');
          results.push(false);
        } catch(e) { results.push(e.name==='SecondPasswordUnconfirmed'); }
      }
      const kept = await buildCard({...draft,lock:{mode:'keep'}},original,true,'fixture');
      results.push(kept.locked && kept.card.code===original.code &&
        kept.card.cardholderName===draft.cardholderName && !kept.check);
      const created = await buildCard({...draft,lock},undefined,false,'fixture');
      results.push(created.locked && !!created.check);
      const previous = {number:original.number,cardholderName:'Earlier (test)',brand:'Visa'};
      const restored = {...draft,brand:'Other',...storedSecrets(previous)};
      results.push(restored.cardholderName===draft.cardholderName && restored.brand==='Other' &&
        restored.number===previous.number && ['code','expMonth','expYear'].every(k=>restored[k]===undefined));
      return results;
    }""", secrets.token_hex(12))
    check(all(checks), "card write unit indexes " + str([i for i, v in enumerate(checks) if not v]))


def fingerprint_units(page):
    results = ev(page, """async () => {
      const card = {number:'4111111111111111', code:'007', expMonth:'01', expYear:'2030'};
      const hash = await cardFingerprint(card);
      const device = {check:'verified', fingerprints:{a:hash}};
      const result = [
        atob(hash).length === 32,
        await cardFingerprint({...card, brand:'Other', cardholderName:'Edited'}) === hash,
        await cardFingerprint({code:null}) === await cardFingerprint({}),
        checkAfterSync(device, {a:hash,b:hash}) === device && !device.fingerprints.b,
        checkAfterSync(device, {}) === device,
        checkAfterSync({check:'old'}, {a:hash}).stale,
        !checkAfterSync({}, {a:hash}).stale
      ];
      for (const key of Object.keys(card)) {
        const edited = {...card,[key]:undefined};
        const current = {a:await cardFingerprint(edited)};
        const stale = checkAfterSync(device,current);
        result.push(stale.stale && !stale.check && checkAfterSync(stale,{a:hash}).stale);
        const added = await checkAfterWrite(stale,'b',card,'unverified');
        result.push(added.stale && !added.check);
        const local = await checkAfterWrite(device,'a',edited);
        result.push(checkAfterSync(local,current).check === device.check);
        const plain = await checkAfterWrite(device,'a',null);
        result.push(!plain.fingerprints.a && checkAfterSync(plain,current).check === device.check);
      }
      return result;
    }""")
    check(all(results), "fingerprint assertion indexes " + str([i for i, v in enumerate(results) if not v]))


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
    cards = {}
    writes = []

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
            return route.fulfill(json={"profile": {"id": user_id}, "ciphers": list(cards.values()), "folders": folders})
        if path.startswith("/eu/api/ciphers") and request.method in ("POST", "PUT"):
            cid = str(uuid.uuid4()) if request.method == "POST" else path.split("/")[-1]
            writes.append(cid)
            if challenge == "fail-second" and len(writes) == 2:
                return route.fulfill(status=503)
            body = json.loads(request.post_data)
            check("4111111111111111" not in request.post_data and not body.get("fields"), "card leak")
            cards[cid] = {**body, "id": cid, "object": "cipher", "edit": True, "viewPassword": True,
                          "collectionIds": [], "organizationUseTotp": False, "permissions": {"delete": True, "restore": True},
                          "creationDate": "2026-01-01T00:00:00Z", "revisionDate": "2026-01-02T00:00:00Z"}
            return route.fulfill(json=cards[cid])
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
    def card_checks():
        checks = ev(page, r"""async ([pw, pw2, master]) => {
          const card = {number:'4111111111111111', code:'070', expMonth:'07', expYear:'2030', brand:'Visa',
            lock: {mode:'lock', secondPassword:pw, newSecondPassword:true}};
          const draft = {id:null, type:'card', name:'Local card (test)', fields:[], favorite:false, card};
          for (const invalid of [{number:"4111111111111112"}, {code:"x"}]) {
            try {
              await core.save({...draft, card:{...card, ...invalid}});
              return [false];
            } catch(e) {
              if(e.name !== "InvalidCard" || core.hasCardCheck()) return [false];
            }
          }
          const id = await core.save(draft);
          if (!core.secondPasswordRemembered()) return [false];
          const id2 = await core.save({...draft, name:'Skipped card (test)',card:{...card,lock:{mode:'lock'}}});
          await core.sync();
          const summary = core.items().find(i => i.id === id);
          const detail = await core.item(id);
          const result = [summary.cardLocked, summary.subtitle === 'Visa, *1111',
             ['number','code','expMonth','expYear'].every(k => detail.card[k] == null)];
          const matches = v => ['number','code','expMonth','expYear'].every(k => v[k] === card[k]);
          result.push(matches(await core.revealCard(id2)));
          const db = await core.store.open();
          const records = await new Promise(resolve => {
            const request = db.transaction('kv').objectStore('kv').getAll();
            request.onsuccess = () => resolve(request.result);
          });
          const containsSecret = value => value instanceof CryptoKey || value === pw ||
            (value && typeof value === 'object' && Object.values(value).some(containsSecret));
          result.push(!containsSecret(records));
          core.forgetSecondPassword();
          result.push(!await core.revealCard(id), !await core.revealCard(id,pw2),
            !core.secondPasswordRemembered());
          await core.updateSettings({rememberSecondPassword:0});
          result.push(matches(await core.revealCard(id,pw)), !await core.revealCard(id));
          await core.updateSettings({rememberSecondPassword:'untilLock'});
          result.push(await core.checkSecondPassword(pw) === 'ok', core.secondPasswordRemembered());
          core.lock();
          result.push(!core.cardKey.entry, await core.unlock(master), !await core.revealCard(id));
          await core.updateSettings({rememberSecondPassword:5});
          result.push(matches(await core.revealCard(id, pw)), await core.revealCard(id, pw2) === null);
          await core.save({...draft, id, card:{...card, number:null, code:null, expMonth:null,
            expYear:null, lock:{mode:'keep'}}});
          result.push(matches(await core.revealCard(id, pw)));
          await core.setCardLocked(id, false);
          const raw = (await core.item(id)).card;
          result.push(/^411111[0-9]{6}1111$/.test(raw.number), /^\d{3}$/.test(raw.code),
            !matches(raw), !raw.locked);
          await core.setCardLocked(id, true);
          const changed = await core.changeSecondPassword(pw, pw2, [id, id]);
          await core.sync();
          result.push(changed.changed === 1, !core.secondPasswordRemembered(), !await core.revealCard(id),
           matches(await core.revealCard(id, pw2)),
           await core.revealCard(id, pw) === null);
          await core.setCardLocked(id2, false);
          result.push(JSON.stringify((await core.item(id2)).card) === JSON.stringify(raw));
          await core.save({...draft, id, card:{...card, lock:{mode:'unlock',secondPassword:pw2}}});
          result.push(matches((await core.item(id)).card), !(await core.item(id)).card.locked);
          result.push(!core.hasSecondPassword());
          const dated = {...card, expYear:"2060", lock:{mode:"lock", secondPassword:pw2, newSecondPassword:true}};
          const third = await core.save({...draft, name:"Outside range (test)", card:dated});
          await core.sync();
          result.push((await core.revealCard(third, pw2)).expYear === "2060");
          await core.setCardLocked(third, false);
          result.push((await core.item(third)).card.expYear === "2060");
          return result;
        }""", [secrets.token_hex(12), secrets.token_hex(12), password])
        check(all(checks), "card assertion indexes " + str([i for i, v in enumerate(checks) if not v]))
    step("card masking, remembered key, IndexedDB, device choices, rotation and unlock", card_checks)

    test_pw, next_pw = secrets.token_hex(12), secrets.token_hex(12)

    def confirmed_writes():
        nonlocal challenge
        old, new = test_pw, next_pw
        ids = ev(page, """async pw => {
          const card = {number:'4111111111111111',code:'080',expMonth:'06',expYear:'2031',
            lock:{mode:'lock',secondPassword:pw,newSecondPassword:true}};
          const draft = {id:null,type:'card',name:'Confirmed A (test)',fields:[],favorite:false,card};
          const a = await core.save(draft);
          const b = await core.save({...draft,name:'Confirmed B (test)',card:{...card,code:null}});
          await core.sync();
          const key = core.cardDeviceKey();
          await core.store.delete(key);
          await core.sync();
          window.testCards = {a,b,draft,key};
          return [a,b];
        }""", old)
        check(ev(page, """async ()=>{
          const {a,draft} = testCards;
          const before = (await core.decryptOne(a)).card;
          await core.save({...draft,id:a,notes:'metadata',card:{...draft.card,lock:{mode:'keep'}}});
          const after = await core.decryptOne(a);
          return !core.hasCardCheck() && after.notes === 'metadata' &&
            JSON.stringify(before) === JSON.stringify(after.card);
        }"""), "metadata edit changed locked values")
        writes.clear()
        check(ev(page, """async ([pw,next])=>{
          const {a,b,draft} = testCards;
          const rejects = async (fn, name='SecondPasswordUnconfirmed') => {
            try { await fn(); return false; } catch(e) { return e.name === name; }
          };
          const save = lock => core.save({...draft,id:a,card:{...draft.card,lock}});
          const change = () => core.changeSecondPassword(pw,next,[a,b]);
          if (core.hasCardCheck() || !await rejects(change)) return false;
          for (const mode of ['lock','unlock']) {
            if (!await rejects(()=>save({mode,secondPassword:pw,newSecondPassword:true}))) return false;
          }
          const preview = await core.revealCard(a,pw);
          if (!preview.confirm || core.secondPasswordRemembered() || !await rejects(change)) return false;
          await preview.confirm();
          if (!core.secondPasswordRemembered() || !await core.revealCard(a)) return false;
          if (!await rejects(()=>core.changeSecondPassword(next,pw,[a]),'SecondPasswordWrong')) return false;
          for (const mode of ['lock','unlock']) {
            if (!await rejects(()=>save({mode,secondPassword:next}),'SecondPasswordWrong')) return false;
          }
          const set = core.store.set;
          core.store.set = async () => {throw new Error('storage full')};
          try {
            return await rejects(change,'Error') && !core.lastSecondPasswordChange();
          } finally { core.store.set = set; }
        }""", [old, new]), "unconfirmed, wrong password or failed backup accepted")
        check(not writes, "failed checks wrote cards")
        challenge = "fail-second"
        check(ev(page, """async ([pw,next])=>{
          const {a,b,key} = testCards;
          const before = [core.cipherRepo.map.get(a),core.cipherRepo.map.get(b)];
          const edit = core.replaceSecrets;
          let committed = false;
          core.replaceSecrets = async function(...args) {
            const saved = (await this.store.get(key)).backup;
            committed = saved.time > 0 && saved.cards.length === 2 &&
              saved.cards.every(({cipher},i) => JSON.stringify(cipher) === JSON.stringify(before[i]));
            return edit.apply(this,args);
          };
          try {
            const r = await core.changeSecondPassword(pw,next,[a,b,a]);
            return committed && r.changed===1 && r.failed===1 && !!core.lastSecondPasswordChange()
              && !core.secondPasswordRemembered();
          } finally { core.replaceSecrets = edit; }
        }""", [old,new]), "partial change or encrypted backup")
        check(writes == ids, "wrong selection")
        writes.clear()
        check(ev(page, """async ([pw,next]) => {
          await core.sync();
          for (const args of [[pw,pw],[next,next],[]]) {
            try { await core.undoLastSecondPasswordChange(...args); return false; }
            catch(e) { if (e.name !== 'SecondPasswordWrong') return false; }
          }
          try { await core.undoLastSecondPasswordChange(next,pw); }
          catch { return !!core.lastSecondPasswordChange(); }
          return false;
        }""", [old,new]) and writes == ids, "failed undo lost backup or wrong password wrote data")
        challenge = "refresh"
        check(ev(page, """async ([pw,next,master])=>{
          const {a,b,key,draft} = testCards;
          core.lock();
          if (!await core.unlock(master) || !core.lastSecondPasswordChange()) return false;
          await core.checkSecondPassword(next);
          if (!core.secondPasswordRemembered()) return false;
          await core.undoLastSecondPasswordChange(next,pw);
          if (core.secondPasswordRemembered()) return false;
          await core.sync();
          if (core.lastSecondPasswordChange() || (await core.store.get(key)).backup ||
              (await core.revealCard(a,pw))?.code !== '080' || await core.revealCard(a,next) ||
              (await core.revealCard(b,pw))?.code !== null) return false;
          await core.changeSecondPassword(pw,next,[a,b]);
          await core.setCardLocked(a,false);
          await core.changeSecondPassword(next,pw,[a]);
          await core.save({...draft,id:a,notes:'Keep this edit',card:{...draft.card,lock:{mode:'keep'}}});
          const last = (await core.store.get(key)).backup;
          if (last.cards.length !== 1 || last.cards[0].cipher.id !== a) return false;
          await core.undoLastSecondPasswordChange(pw,next);
          const restored = await core.item(a);
          if (restored.card.locked || restored.notes !== 'Keep this edit') return false;
          await core.setCardLocked(a,true);
          if ((await core.revealCard(a,next))?.code !== '080') return false;
          await core.changeSecondPassword(next,pw,[a,b]);
          return !!core.lastSecondPasswordChange();
        }""", [old,new,password]), "retry or replacement of backup")
    step("confirmed writes, backup ordering, partial change, undo retry and replacement", confirmed_writes)

    def remote_changes():
        # Reuse the server's encrypted responses but restore the receiving device's
        # local state after each simulated remote edit.
        ok = ev(page, """async ([pw,next,master]) => {
          const {a,b,key,draft} = testCards;
          const receiver = await core.store.get(key);
          const syncAsReceiver = async device => {
            await core.store.set(key,device);
            await core.sync();
          };
          const save = (id,code,lock) => core.save({...draft,id,card:{...draft.card,code,lock}});
          const lock = {mode:'lock',secondPassword:pw};
          await save(a,null,{mode:'keep'});
          const added = await save(null,'246',lock);
          await syncAsReceiver(receiver);
          if (!core.hasCardCheck() || core.cardDevice.fingerprints[added]) return false;
          await save(b,'321',lock);
          await core.sync();
          if (!core.hasCardCheck()) return false;
          const sender = await core.store.get(key);
          if (!core.secondPasswordRemembered()) return false;
          await syncAsReceiver(receiver);
          if (!core.cardCheckStale() || core.cardKey.entry || await core.revealCard(a)) return false;
          core.lock();
          await syncAsReceiver(receiver);
          if (!await core.unlock(master) || core.hasCardCheck() || !core.cardCheckStale()) return false;
          const preview = await core.revealCard(a,pw);
          const stale = await core.store.get(key);
          await syncAsReceiver(sender);
          await core.changeSecondPassword(pw,next,[a,b,added]);
          await syncAsReceiver(stale);
          try { await preview.confirm(); return false; }
          catch(e) { if (e.name !== 'SecondPasswordUnconfirmed') return false; }
          core.lock();
          if (!await core.unlock(master) || !core.cardCheckStale()) return false;
          await save(a,null,{mode:'keep'});
          await save(null,'247',{...lock,secondPassword:next,newSecondPassword:true});
          await core.sync();
          return !core.hasCardCheck() && core.cardCheckStale() && !!core.lastSecondPasswordChange()
            && !core.secondPasswordRemembered();
        }""", [test_pw, next_pw, password])
        check(ok, "stale persistence, sync race or additions")
        writes.clear()
        check(ev(page, """async ([old,next]) => {
          const {a,b,key,draft} = testCards;
          const denied = async fn => {
            try { await fn(); return false; } catch(e) { return e.name==='SecondPasswordUnconfirmed'; }
          };
          for (const pw of [old,next]) {
            if (!await denied(()=>core.changeSecondPassword(pw,old,[a,b]))) return false;
            for (const mode of ['lock','unlock']) {
              const lock = {mode,secondPassword:pw,newSecondPassword:true};
              if (!await denied(()=>core.save({...draft,id:a,card:{...draft.card,lock}}))) return false;
            }
          }
          if (!await denied(()=>core.undoLastSecondPasswordChange())) return false;
          if (!(await core.revealCard(a,old))?.confirm) return false;
          const preview = await core.revealCard(b,next);
          if (preview?.code!=='321' || core.hasCardCheck()) return false;
          await preview.confirm();
          await core.sync();
          const device = await core.store.get(key);
          return !core.cardCheckStale() && core.hasCardCheck() &&
            core.items().filter(i=>i.cardLocked).every(i=>device.fingerprints[i.id]) &&
            !await core.revealCard(a,old) && !(await core.revealCard(a,next)).confirm;
        }""", [test_pw, next_pw]), "stale guards or re-confirmation")
        check(not writes, "protected write before re-confirmation")
        check(ev(page, """async () => {
          const {key} = testCards;
          const device = await core.store.get(key);
          delete device.fingerprints;
          await core.store.set(key,device);
          await core.sync();
          const migrated = await core.store.get(key);
          return !core.hasCardCheck() && migrated.stale && !migrated.check && !!migrated.backup &&
            !core.cardKey.entry;
        }"""), "check without a baseline remained trusted")
    step("remote edits, stale previews, persistence and re-confirmation", remote_changes)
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

    def switch_account():
        nonlocal user_id, token
        check(ev(page, "pw=>core.unlock(pw)", password), "unlock before switch")
        check(ev(page, """async pw => {
          const preview = await core.revealCard(testCards.a,pw);
          await preview.confirm();
          if (!core.secondPasswordRemembered()) return false;
          await core.logout();
          return !core.cardKey.entry && !core.secondPasswordRemembered();
        }""", next_pw), "key survived logout")
        user_id = str(uuid.uuid4())
        claims["sub"] = user_id
        token = "stub." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode() + ".stub"
        new_device()
        check(ev(page, """async () => !core.cardKey.entry && !core.secondPasswordRemembered() &&
            !await core.revealCard(testCards.a)"""), "key survived account switch")
    challenge = "new"
    step("logout and account switch drop key", switch_account)
    for challenge, method in [("0", "authenticator"), ("1", "email")]:
        ev(page, "() => core.logout()")
        check(ev(page, "async () => !await core.store.get(testCards.key)"), "logout kept backup")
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
    check(ev(page, "() => !core.hasCardCheck() && core.items().every(i=>i.cardLocked)"), "logout kept device choices")
    challenge = "remember"
    step("remembered two factor", lambda: check(login()["kind"] == "ok", "remember failed"))
    ev(page, "() => core.updateSettings({rememberSecondPassword:15})")
    page.reload()
    ev(page, "() => core.start()")
    check(ev(page, "() => core.settings().rememberSecondPassword === 15 && !core.cardKey.entry"), "setting reload")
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
                step("list and item labels", lambda: label_units(page))
                step("sliding timer, expiry and settings units", lambda: memory_units(page))
                step("card write unit tests", lambda: card_write_units(page))
                step("fingerprint unit tests", lambda: fingerprint_units(page))
                local_checks(page)
                print(engine.name, "local checks passed")
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
