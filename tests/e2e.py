import asyncio, json, sys
from playwright.async_api import async_playwright
# Run from repo root:  python3 -m http.server 8080 &  then  python3 tests/e2e.py
import os
BASE=os.environ.get('BASE','http://localhost:8080/')
VERSION_FILE=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','version.json')
CHROME=os.environ.get('CHROME')
import os, tempfile
SHOTS=os.path.join(tempfile.gettempdir(),'')
errors=[]
async def fakes(route):
    u=route.request.url
    if 'photon.komoot.io/api' in u:
        q=u.split('q=')[1].split('&')[0]
        feats=[{"geometry":{"coordinates":[153.0300,-27.4600]},"properties":{"name":"Fortitude Valley Station","city":"Brisbane","district":"Fortitude Valley"}},
               {"geometry":{"coordinates":[153.1180,-27.3842]},"properties":{"name":"Brisbane Airport","city":"Brisbane"}}]
        await route.fulfill(json={"features":feats})
    elif 'photon.komoot.io/reverse' in u:
        await route.fulfill(json={"features":[{"geometry":{"coordinates":[153.0251,-27.4698]},"properties":{"housenumber":"100","street":"Queen Street","city":"Brisbane","district":"Brisbane City"}}]})
    elif 'router.project-osrm.org' in u:
        await route.fulfill(json={"routes":[{"distance":15200,"duration":1260,"geometry":{"coordinates":[[153.0251,-27.4698],[153.05,-27.44],[153.118,-27.3842]]}}]})
    elif 'tile.openstreetmap.org' in u:
        await route.fulfill(status=204)
    elif 'openfreemap.org' in u:
        await route.fulfill(status=503)  # sandbox can't reach it: exercises the fallback map
    else:
        await route.continue_()

async def newpage(ctx, name):
    p=await ctx.new_page()
    p.on('console', lambda m: errors.append(f'[{name}] {m.type}: {m.text}') if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    p.on('pageerror', lambda e: errors.append(f'[{name}] PAGEERROR {e}'))
    await p.route('**/*', fakes)
    await p.goto(BASE); 
    return p

async def signup(p, name, email, role):
    await p.wait_for_selector('text=Create an account')
    await p.click('text=Create an account')
    await p.fill('input[name=name]', name); await p.fill('input[name=phone]','0400 000 00'+str(len(name)%10))
    await p.fill('input[name=email]', email); await p.fill('input[name=password]','secret123')
    await p.click(f'label:has(input[value={role}])')
    await p.check('input[name=agree]')
    await p.click('button[type=submit]')

async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch(**({'executable_path':CHROME} if CHROME else {}), args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':400,'height':820}, geolocation={'latitude':-27.4698,'longitude':153.0251}, permissions=['geolocation'])
        admin=await newpage(ctx,'admin'); await signup(admin,'Ava Admin','admin@x.com','admin')
        await admin.wait_for_selector('text=Where to?'); print('admin signed up')
        driver=await newpage(ctx,'driver'); await signup(driver,'Dan Driver','dan@x.com','driver')
        await driver.wait_for_selector('text=Start driver application'); await driver.click('text=Start driver application')
        await driver.wait_for_selector('#drvForm')
        f={'payId':'0412345678','make':'Toyota','model':'Camry','colour':'White','year':'2021','plate':'abc123','daNumber':'DA999','daExpiry':'2027-06-30','bhslNumber':'BH777','bhslExpiry':'2026-12-20'}
        for k,v in f.items(): await driver.fill(f'#drvForm [name={k}]', v)
        await driver.check('#drvForm [name=declared]')
        await driver.click('#drvForm button[type=submit]')
        await driver.wait_for_selector('text=Application under review'); print('driver applied')
        await driver.screenshot(path=SHOTS+'1-driver-pending.png')
        # admin approves
        await admin.click('[data-act=openMenu]'); await admin.click('[data-p=admin]')
        await admin.wait_for_selector('text=Dan Driver'); await admin.screenshot(path=SHOTS+'2-admin-drivers.png')
        await admin.click('[data-act=setDriverStatus][data-s=approved]')
        await driver.wait_for_selector('text=GO ONLINE'); print('approved; expiry warning shown:', await driver.locator('.warn.soft').count())
        await driver.click('text=GO ONLINE'); await driver.wait_for_selector("text=You're online"); print('driver online')
        # rider
        rider=await newpage(ctx,'rider'); await signup(rider,'Rita Rider','rita@x.com','rider')
        await rider.wait_for_selector('text=Where to?'); await rider.wait_for_timeout(500)
        print('rider sees drivers online:', await rider.locator('text=online near you').count())
        await rider.screenshot(path=SHOTS+'3-rider-home.png')
        await rider.click('text=Brisbane Airport')
        await rider.wait_for_selector('[data-act=requestRide]'); await rider.wait_for_timeout(400)
        await rider.fill('#inNotes','2 suitcases')
        await rider.click('[data-act=selType][data-t=xl]')
        notes=await rider.input_value('#inNotes'); print('notes kept after type change:', notes)
        await rider.click('[data-act=selType][data-t=standard]')
        price=await rider.inner_text('[data-act=requestRide]'); print('quote button:', price)
        await rider.screenshot(path=SHOTS+'4-rider-quote.png')
        await rider.click('[data-act=requestRide]')
        await rider.wait_for_selector('text=Finding your driver'); print('ride requested')
        await rider.screenshot(path=SHOTS+'5-rider-searching.png')
        await driver.wait_for_selector('[data-act=accept]'); await driver.screenshot(path=SHOTS+'6-driver-request.png')
        await driver.click('[data-act=accept]')
        await rider.wait_for_selector('text=Your driver is on the way'); print('rider sees driver:', (await rider.inner_text('.driver-card')).replace('\n',' | '))
        await rider.screenshot(path=SHOTS+'7-rider-driver-coming.png')
        await driver.wait_for_selector("text=I've arrived"); await driver.screenshot(path=SHOTS+'8-driver-pickup.png')
        await driver.click("text=I've arrived"); await rider.wait_for_selector('text=Your driver has arrived'); print('arrived ok')
        await driver.click('text=Start trip'); await rider.wait_for_selector('text=On the way to'); print('in progress ok')
        await driver.click('text=Complete trip'); await driver.click('#mOk')
        await driver.wait_for_selector('text=Payment received'); await driver.screenshot(path=SHOTS+'9-driver-collect.png')
        await rider.wait_for_selector("text=You've arrived"); await rider.screenshot(path=SHOTS+'10-rider-complete.png')
        await rider.click('[data-act=star][data-n="5"]'); await rider.click('text=Submit rating')
        await rider.wait_for_selector('text=Where to?'); print('rider rated + back home')
        await driver.click('text=Payment received'); await driver.wait_for_selector("text=You're online"); print('driver back online')
        # earnings
        await driver.click('[data-act=openMenu]'); await driver.click('[data-p=earnings]'); await driver.wait_for_selector('.stats')
        print('earnings:', (await driver.inner_text('.stats')).replace('\n',' | '))
        await driver.screenshot(path=SHOTS+'11-driver-earnings.png'); await driver.click('[data-act=closePage]')
        # driver cancel flow + rider sees it
        await rider.click('text=Where to?'); await rider.fill('#inDrop','valley'); await rider.wait_for_selector('[data-act=pickResult]')
        await rider.click('[data-act=pickResult] >> nth=0'); await rider.wait_for_selector('[data-act=requestRide]'); await rider.click('[data-act=requestRide]')
        await driver.wait_for_selector('[data-act=accept]'); await driver.click('[data-act=accept]')
        await driver.wait_for_selector('text=Cancel trip'); await driver.click('text=Cancel trip'); await driver.fill('#modalInput','flat tyre'); await driver.click('#mOk')
        await rider.wait_for_selector('text=Your driver cancelled'); print('rider notified of driver cancel')
        await rider.click('text=Request again'); await rider.wait_for_selector('[data-act=requestRide]'); print('rebook quote shown')
        # schedule
        await rider.click('[data-act=whenLater]')
        await rider.evaluate("document.querySelector('#inAt').value = (()=>{const d=new Date(Date.now()+3*3600e3);const p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes())})()")
        await rider.click('[data-act=requestRide]')
        await rider.wait_for_selector('h4:text("Upcoming")'); print('scheduled ride upcoming')
        await rider.screenshot(path=SHOTS+'12-rider-upcoming.png')
        await driver.wait_for_selector('.tag.sched'); await driver.click('[data-act=accept]')
        await rider.wait_for_selector('text=Driver confirmed'); print('rider sees scheduled confirmed')
        await driver.wait_for_selector('text=Your upcoming trips'); print('driver sees upcoming, still online:', await driver.locator("text=You're online").count())
        # admin rides + pricing
        await admin.click('[data-act=adminTab][data-t=rides]'); await admin.wait_for_selector('table')
        print('admin stats:', (await admin.inner_text('.stats')).replace('\n',' | '))
        async with admin.expect_download() as dl: await admin.click('text=Export CSV')
        d=await dl.value; path=await d.path(); print('CSV lines:', len(open(path).read().strip().split('\n')))
        await admin.click('[data-act=adminTab][data-t=pricing]'); await admin.fill('#priceForm [name=perKm]','1.6'); await admin.click('#priceForm button[type=submit]')
        await admin.wait_for_selector('text=Pricing saved'); print('pricing saved')
        await admin.screenshot(path=SHOTS+'13-admin-pricing.png')
        # update check
        await admin.click('[data-act=closePage]'); await admin.click('[data-act=openMenu]'); await admin.click('text=Check for updates')
        await admin.wait_for_selector("text=latest version"); print('update check: up to date')
        original=open(VERSION_FILE).read()
        open(VERSION_FILE,'w').write('{"version":"9.9.9","notes":"Test update"}')
        await admin.click('[data-act=openMenu]'); await admin.click('text=Check for updates')
        await admin.wait_for_selector('text=Update now'); print('update banner shown')
        await admin.screenshot(path=SHOTS+'14-update-banner.png')
        async with admin.expect_navigation(): await admin.click('text=Update now')
        await admin.wait_for_selector('text=Where to?')
        await admin.click('[data-act=openMenu]'); print('after update, menu shows:', await admin.inner_text('.ver')); await admin.mouse.click(380, 400)
        open(VERSION_FILE,'w').write(original)
        # delete account
        await rider.click('[data-act=openMenu]'); await rider.click('[data-p=account]'); await rider.click('text=Delete my account')
        await rider.fill('#modalInput','secret123'); await rider.click('#mOk'); await rider.wait_for_selector('text=Sign in to continue'); print('account deleted')
        await b.close()
    print('\nERRORS:' , '\n'.join(errors) if errors else 'none')
asyncio.run(main())
