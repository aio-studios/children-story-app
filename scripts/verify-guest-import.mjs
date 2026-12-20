// End-to-end verification of the guest -> sign-in import (#92 Step 11).
//
// DESTRUCTIVE: deletes every story belonging to TEST_USER_EMAIL. Throwaway account, dev project only.
//
// Free: stories are seeded into localStorage or through PostgREST, and the one case that creates a
// story in the app answers the AI routes from here. Every claim is checked against the database.
//
//   npm run dev  &&  node scripts/verify-guest-import.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = REPO + '/.playwright-shots';
const APP = 'http://localhost:3000';
const SLOT = 'storykins:continue-story';
const LIVE_REF = 'xbmhlczhufgbumukcdvu';

const { createChunks } = await import(REPO + '/node_modules/@supabase/ssr/dist/module/utils/chunker.js');
const { stringToBase64URL } = await import(REPO + '/node_modules/@supabase/ssr/dist/module/utils/base64url.js');

const env = Object.fromEntries(fs.readFileSync(REPO + '/.env.local', 'utf8')
  .split('\n').filter(l => l.includes('=') && !l.trim().startsWith('#'))
  .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]));

const URL_ = env.NEXT_PUBLIC_SUPABASE_URL, KEY = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const ref = new URL(URL_).hostname.split('.')[0];
if (ref === LIVE_REF) throw new Error('.env.local points at the LIVE project - refusing to run');

async function signIn() {
  const res = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.TEST_USER_EMAIL, password: env.TEST_USER_PASSWORD }),
  });
  const session = await res.json();
  if (!session.access_token) throw new Error('sign-in failed: ' + JSON.stringify(session));
  return session;
}
const session = await signIn();
const auth = { apikey: KEY, Authorization: `Bearer ${session.access_token}` };

const wipe = () => fetch(`${URL_}/rest/v1/stories?id=neq.00000000-0000-0000-0000-000000000000`,
  { method: 'DELETE', headers: { ...auth, Prefer: 'return=minimal' } });
const rows = async () => (await fetch(`${URL_}/rest/v1/stories?select=*&order=updated_at.desc`, { headers: auth })).json();

const selections = {
  genre: { type: 'preset', genreId: 'fantasy' }, character: { type: 'preset', characterId: 'ember' },
  length: 'quick', readingLevel: 'early-reader', tone: 'playful', lesson: { type: 'preset', lessonId: 'kindness' },
};
const PROSE = Array.from({ length: 14 }, (_, i) =>
  `Paragraph ${i + 1}. Ember the dragon warmed the mountain, and the village below slept soundly under a sky full of quiet stars.`).join('\n\n');
const COVER = 'https://example.public.blob.vercel-storage.com/story-covers/guest-import-test.png';

const FINISHED = { title: 'The Kindness Dragon', story: PROSE, ...selections, imageUrl: COVER, progress: 1, timeSpent: 200_000 };
const HALF_READ = { title: 'The Half-Read Dragon', story: PROSE, ...selections, progress: 0.4, timeSpent: 12_000 };
const INTERACTIVE = {
  mode: 'interactive', progress: 0.5,
  interactive: {
    title: 'The Forking Path', selections, arc: { min: 3, max: 4, current: 2 },
    beats: ['Ember found a door in the hill.', 'Behind it, a lantern flickered.'],
    choices: ['Pick up the lantern', 'Close the door'],
    beatChoices: [['Open it', 'Walk on'], ['Pick up the lantern', 'Close the door']], ended: false,
  },
};

async function seedRows(count) {
  const res = await fetch(`${URL_}/rest/v1/stories`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(Array.from({ length: count }, (_, i) => ({
      user_id: session.user.id, mode: 'classic', title: `Saved ${i + 1}`, selections, content: { story: `Story ${i + 1}. ${PROSE}` },
    }))),
  });
  if (!res.ok) throw new Error('seed failed: ' + await res.text());
}

function cookies(s = session) {
  const stored = {
    access_token: s.access_token, token_type: s.token_type, expires_in: s.expires_in,
    expires_at: s.expires_at ?? Math.floor(Date.now() / 1000) + s.expires_in, refresh_token: s.refresh_token, user: s.user,
  };
  return createChunks(`sb-${ref}-auth-token`, 'base64-' + stringToBase64URL(JSON.stringify(stored)))
    .map(c => ({ name: c.name, value: c.value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }));
}

let pass = 0, fail = 0;
const check = (n, c, extra = '') => { c ? (pass++, console.log('  PASS  ' + n)) : (fail++, console.log('  FAIL  ' + n + ' ' + extra)); };

fs.mkdirSync(SHOTS, { recursive: true });
const { chromium } = await import(REPO + '/node_modules/playwright/index.mjs');
const browser = await chromium.launch();
const IPHONE = { width: 390, height: 844 };
const HIDE = 'nextjs-portal { display: none !important; }';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const errs = [];
// `expectErrors`: the two cases that break the network on purpose log errors, which is correct there.
async function context({ expectErrors = false, ...options } = {}) {
  const ctx = await browser.newContext({ viewport: IPHONE, ...options });
  await ctx.route('**/story-covers/**', r => r.fulfill({ contentType: 'image/png', body: PIXEL }));
  ctx.on('page', p => {
    p.on('pageerror', e => errs.push(String(e)));
    if (!expectErrors) p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  });
  return ctx;
}
const open = async (p, url = '/create') => {
  await p.goto(APP + url, { waitUntil: 'networkidle' });
  await p.addStyleTag({ content: HIDE });
  await p.waitForTimeout(1200);
};
// A guest with `story` on this device, sitting on Home.
async function guest(ctx, story) {
  const p = await ctx.newPage();
  await open(p);
  await p.evaluate(([k, v]) => { localStorage.setItem(k, v); localStorage.setItem('storykins:has-created', '1'); },
    [SLOT, JSON.stringify({ ...story, savedAt: Date.now() })]);
  return p;
}
const slotOf = p => p.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null'), SLOT);
const note = p => p.locator('.sk-import-note');
const noteText = async p => (await note(p).count()) ? note(p).innerText() : '';

console.log('\nGUEST: NOTHING HAPPENS BEFORE SIGN-IN');
await wipe();
{
  const ctx = await context();
  const p = await guest(ctx, FINISHED);
  const calls = [];
  p.on('request', r => { if (r.url().includes('supabase.co')) calls.push(r.url()); });
  await open(p);
  check('no note for a guest', await note(p).count() === 0);
  check('no Supabase calls for a guest', calls.length === 0, calls.join(' '));
  check('nothing in the database', (await rows()).length === 0);

  console.log('\nA FINISHED STORY, WITH A COVER');
  await ctx.addCookies(cookies());
  await open(p);
  const [row, ...rest] = await rows();
  check('exactly one row', !!row && rest.length === 0, `got ${rest.length + (row ? 1 : 0)}`);
  check('title, prose and setup came across', row?.title === FINISHED.title && row?.content?.story === PROSE && row?.selections?.character?.characterId === 'ember');
  check('the cover came across', row?.image_url === COVER, row?.image_url);
  check('reading position came across', row?.progress === 1 && row?.time_spent === 200_000, `${row?.progress} ${row?.time_spent}`);
  check('marked opened, so a regenerate cannot overwrite it', row?.opened === true);
  check('the note names the story', (await noteText(p)) === 'We saved “The Kindness Dragon” to your library.', await noteText(p));
  check('it is on the Home shelf without a reload', await p.locator('.sk-cover-card-live', { hasText: FINISHED.title }).count() === 1);
  check('the device copy now points at its row', (await slotOf(p))?.id === row?.id);
  await p.screenshot({ path: SHOTS + '/step11-saved-light.png' });

  await open(p);
  check('a reload does not save it again', (await rows()).length === 1);
  check('a reload does not announce it again', await note(p).count() === 0);

  console.log('\nDELETED FROM THE LIBRARY, IT STAYS DELETED');
  await open(p, '/library');
  // The cover is a made-up address, so there is no real picture to ask the app to remove.
  await ctx.route('**/api/delete-illustration', r => r.fulfill({ json: { ok: true } }));
  await p.locator('.sk-lib-dots').first().click();
  await p.locator('.sk-lib-menu-danger').click();
  await p.locator('.sk-lib-danger-btn').click();
  await p.waitForTimeout(1500);
  await open(p);
  check('it does not come back', (await rows()).length === 0);
  await ctx.close();
}

console.log('\nHALF-READ, AND INTERACTIVE');
for (const [name, story, verify] of [
  ['classic', HALF_READ, r => Math.abs(r.progress - 0.4) < 0.001 && r.time_spent === 12_000],
  ['interactive', INTERACTIVE, r => r.mode === 'interactive' && r.content.beats.length === 2 && r.content.choices.length === 2 && r.progress === 0.5],
]) {
  await wipe();
  const ctx = await context();
  const p = await guest(ctx, story);
  await ctx.addCookies(cookies());
  await open(p);
  const all = await rows();
  check(`${name}: saved once, at the same place`, all.length === 1 && verify(all[0]), JSON.stringify(all.map(r => [r.title, r.progress])));
  check(`${name}: Continue card still offered`, await p.getByRole('button', { name: /continue/i }).count() > 0);
  await ctx.close();
}

console.log('\nTWO TABS AT ONCE');
for (let round = 1; round <= 4; round++) {
  await wipe();
  const ctx = await context();
  const a = await guest(ctx, HALF_READ);
  const b = await ctx.newPage();
  await ctx.addCookies(cookies());
  await Promise.all([open(a), open(b)]);
  check(`still one row (round ${round})`, (await rows()).length === 1, `got ${(await rows()).length}`);
  await ctx.close();
}

console.log('\nTHE TAB LEFT OPEN MID-STORY');
await wipe();
{
  const ctx = await context();
  const a = await guest(ctx, HALF_READ);
  await open(a);
  await a.getByRole('button', { name: /continue/i }).first().click();
  await a.locator('.story-reader-story').waitFor({ state: 'visible' });
  await ctx.addCookies(cookies());
  const b = await ctx.newPage();
  await open(b);
  check('the tab the email opened saves it', (await rows()).length === 1);
  // What a browser fires when someone switches back to the first tab.
  await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await a.waitForTimeout(2500);
  await a.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await a.waitForTimeout(1500);
  await a.evaluate(() => window.scrollBy(0, -8));
  await a.waitForTimeout(1500);
  const all = await rows();
  check('the first tab does not save it twice', all.length === 1, `got ${all.length}`);
  check('reading on in the first tab reaches the library', all[0]?.progress > 0.9, `progress=${all[0]?.progress}`);
  await ctx.close();
}

console.log('\nRESUME TAPPED BEFORE THE SAVE COMES BACK');
await wipe();
{
  const ctx = await context();
  const p = await guest(ctx, HALF_READ);
  await ctx.addCookies(cookies());
  await ctx.route('**/rest/v1/stories*', async r => {
    if (r.request().method() === 'POST') await new Promise(done => setTimeout(done, 4000));
    await r.fallback();
  });
  await p.goto(APP + '/create');
  await p.getByRole('button', { name: /continue/i }).first().click();
  await p.locator('.story-reader-story').waitFor({ state: 'visible' });
  check('the save really is still on its way', (await rows()).length === 0);
  await p.waitForTimeout(6000);
  await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await p.waitForTimeout(1500);
  await p.evaluate(() => window.scrollBy(0, -8));
  await p.waitForTimeout(1500);
  const all = await rows();
  check('what is read afterwards reaches the library', all.length === 1 && all[0].progress > 0.9, `${all.length} progress=${all[0]?.progress}`);
  await ctx.close();
}

console.log('\nA FAILED SAVE, AND A SAVE WHOSE REPLY WAS LOST');
for (const [name, handler] of [
  ['failed', r => r.abort()],
  ['reply lost', async r => { await r.fetch(); await r.abort(); }],
]) {
  await wipe();
  const ctx = await context({ expectErrors: true });
  const p = await guest(ctx, HALF_READ);
  await ctx.addCookies(cookies());
  await ctx.route('**/rest/v1/stories*', r => r.request().method() === 'POST' ? handler(r) : r.fallback());
  await open(p);
  check(`${name}: says nothing, and keeps the story on the device`, await note(p).count() === 0 && (await slotOf(p))?.title === HALF_READ.title && !(await slotOf(p))?.id);
  await ctx.unroute('**/rest/v1/stories*');
  await open(p);
  const all = await rows();
  check(`${name}: the next visit puts it right, once`, all.length === 1 && (await slotOf(p))?.id === all[0].id, `got ${all.length}`);
  await ctx.close();
}

console.log('\nA FULL LIBRARY');
await wipe();
await seedRows(20);
{
  const before = (await rows()).map(r => r.id).sort().join();
  const ctx = await context();
  const p = await guest(ctx, HALF_READ);
  await ctx.addCookies(cookies());
  await open(p);
  check('no saved story is pushed out', (await rows()).map(r => r.id).sort().join() === before);
  check('the note says why', (await noteText(p)).startsWith('Your library is full, so “The Half-Read Dragon”'), await noteText(p));
  await p.screenshot({ path: SHOTS + '/step11-full-light.png' });
  const victim = (await rows())[0].id;
  await fetch(`${URL_}/rest/v1/stories?id=eq.${victim}`, { method: 'DELETE', headers: auth });
  await open(p);
  const all = await rows();
  check('once there is room, the next visit saves it', all.length === 20 && all.some(r => r.title === HALF_READ.title));
  await ctx.close();
}

console.log('\nMADE WHILE SIGNED IN: LEAVING MID-SAVE DOES NOT DOUBLE IT');
await wipe();
{
  const ctx = await context();
  await ctx.addCookies(cookies());
  await ctx.route('**/api/generate-story', r => r.fulfill({ json: { title: 'Made Signed In', story: PROSE } }));
  await ctx.route('**/api/generate-illustration', r => r.fulfill({ json: { imageUrl: COVER } }));
  await ctx.route('**/rest/v1/stories*', async r => {
    if (r.request().method() === 'POST') await new Promise(done => setTimeout(done, 5000));
    await r.fallback();
  });
  const p = await ctx.newPage();
  await open(p);
  await p.getByRole('button', { name: /^create$/i }).first().click();
  await p.waitForTimeout(700);
  for (let i = 0; i < 3; i++) {
    const next = p.getByRole('button', { name: /continue/i }).first();
    if (await next.count()) { await next.click(); await p.waitForTimeout(900); }
  }
  await p.getByRole('button', { name: /create story/i }).first().click();
  await p.waitForSelector('text=Regenerate');
  // In-app navigation, so the save keeps running - what the nav's Library and Home buttons do.
  await p.evaluate(() => window.next.router.push('/library'));
  await p.waitForURL('**/library');
  await p.evaluate(() => window.next.router.push('/create'));
  await p.waitForURL('**/create');
  await p.waitForTimeout(8000);
  const all = await rows();
  check('one row', all.length === 1, `got ${all.length}`);
  check('no "we saved" note for a normal save', await note(p).count() === 0);
  await ctx.close();
}

console.log('\nA NORMAL SAVE WHOSE REPLY NEVER ARRIVED (reload mid-save)');
for (const [name, story, row] of [
  ['classic', { ...HALF_READ, imageUrl: COVER }, { mode: 'classic', content: { story: PROSE } }],
  ['interactive', INTERACTIVE, { mode: 'interactive', content: (({ title, selections: _s, ...rest }) => rest)({ ...INTERACTIVE.interactive, beats: INTERACTIVE.interactive.beats.slice(0, 1) }) }],
]) {
  await wipe();
  const title = story.title ?? story.interactive.title;
  const res = await fetch(`${URL_}/rest/v1/stories`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: session.user.id, title, selections, ...row }),
  });
  if (!res.ok) throw new Error('seed failed: ' + await res.text());
  const [{ id }] = await rows();
  const ctx = await context();
  const p = await guest(ctx, story);
  await ctx.addCookies(cookies());
  await open(p);
  check(`${name}: finds the existing row instead of adding a copy`, (await rows()).length === 1 && (await slotOf(p))?.id === id, `got ${(await rows()).length}`);
  const [saved] = await rows();
  check(`${name}: and brings it up to date`, saved.progress > 0.3 && (name === 'classic' ? saved.image_url === COVER : saved.content.beats.length === 2), JSON.stringify([saved.progress, saved.image_url]));
  await ctx.close();
}

console.log('\nON A PHONE OVER THE LOCAL NETWORK (no secure-context crypto)');
await wipe();
{
  const ctx = await context();
  await ctx.addInitScript(() => { for (const k of ['randomUUID', 'subtle']) Object.defineProperty(Crypto.prototype, k, { value: undefined }); });
  const p = await guest(ctx, HALF_READ);
  await ctx.addCookies(cookies());
  await open(p);
  check('still saves', (await rows()).length === 1);
  await ctx.close();
}

console.log('\nDARK AND TABLET');
for (const [name, options] of [['dark', { colorScheme: 'dark' }], ['ipad', { viewport: { width: 834, height: 1112 } }], ['ipad-dark', { viewport: { width: 834, height: 1112 }, colorScheme: 'dark' }]]) {
  await wipe();
  const ctx = await context(options);
  const p = await guest(ctx, FINISHED);
  await ctx.addCookies(cookies());
  await open(p);
  check(`note visible at ${name}`, await note(p).isVisible());
  await p.screenshot({ path: `${SHOTS}/step11-saved-${name}.png` });
  await ctx.close();
}

console.log('\nSIGNING IN WITH THE CODE, IN THE SHEET');
// The email and the accepted code are answered from here: a script can't read a mailbox. The wrong code
// goes to the real dev project. Story steps are faked too, so this is a story really made in the app.
async function finishedStoryInTheApp(ctx) {
  let step = 0;
  await ctx.route('**/api/generate-story', r => r.abort());
  await ctx.route('**/api/story-step', r => {
    step++;
    return r.fulfill({ json: { title: 'Six Part Story', beatText: `Part ${step} of the tale.`, choices: step < 6 ? ['Left', 'Right', 'Up'] : [], isEnding: step >= 6 } });
  });
  await ctx.route('**/api/generate-illustration', r => r.fulfill({ json: { imageUrl: COVER } }));
  await ctx.route('**/api/delete-illustration', r => r.fulfill({ json: { ok: true } }));
  await ctx.route('**/auth/v1/otp*', r => r.fulfill({ json: {} }));
  const p = await ctx.newPage();
  await open(p);
  await p.getByRole('button', { name: /^create$/i }).first().click();
  await p.waitForTimeout(700);
  for (let i = 0; i < 3; i++) {
    const next = p.getByRole('button', { name: /continue/i }).first();
    if (await next.count()) { await next.click(); await p.waitForTimeout(900); }
  }
  await p.getByLabel('Make it interactive').click();
  await p.getByRole('button', { name: /create story/i }).first().click();
  for (let i = 0; i < 5; i++) { await p.locator('button.ir-continue').click(); await p.waitForTimeout(500); }
  await p.locator('.sk-sheet').waitFor({ state: 'visible' });
  return p;
}
async function askForCode(p) {
  await p.locator('#sk-signin-email').fill('someone@example.com');
  await p.getByRole('button', { name: 'Send me a code' }).click();
  await p.locator('#sk-signin-code').waitFor({ state: 'visible' });
}
const acceptCode = async (ctx, body) => ctx.route('**/auth/v1/verify*', async r => {
  body?.push(r.request().postDataJSON());
  await r.fulfill({ json: await signIn() });
});

for (const [name, options] of [['iphone', {}], ['iphone-dark', { colorScheme: 'dark' }], ['ipad', { viewport: { width: 834, height: 1112 } }]]) {
  await wipe();
  const ctx = await context({ ...options, expectErrors: true });
  const p = await finishedStoryInTheApp(ctx);
  await askForCode(p);
  await p.screenshot({ path: `${SHOTS}/code-entry-${name}.png` });
  if (name === 'iphone') {
    const box = await p.locator('.sk-sheet').boundingBox();
    check('the sheet fits the screen', box.y >= 0 && box.height <= 844, JSON.stringify(box));
    await p.locator('#sk-signin-code').fill('123');
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    check('a half-typed code is caught before it is sent', (await p.locator('.sk-signin-error').innerText()).includes('whole code'));
    await p.locator('#sk-signin-code').fill('000 000');
    check('spaces in a pasted code are dropped', await p.locator('#sk-signin-code').inputValue() === '000000');
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await p.locator('.sk-signin-error').waitFor({ state: 'visible' });
    check('a wrong code is refused by the real project, with a way forward', (await p.locator('.sk-signin-error').innerText()).includes("didn't work"), await p.locator('.sk-signin-error').innerText());
    check('...and nothing is saved', (await rows()).length === 0);
    await p.screenshot({ path: `${SHOTS}/code-wrong-${name}.png` });
  }
  const sent = [];
  await acceptCode(ctx, sent);
  await p.locator('#sk-signin-code').fill('123456');
  await p.getByRole('button', { name: 'Sign in', exact: true }).click();
  await p.locator('.sk-sheet', { hasText: 'We saved “Six Part Story” to your library.' }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  const all = await rows();
  check(`${name}: the finished story is in the library, whole`, all.length === 1 && all[0].content.beats.length === 6 && all[0].image_url === COVER, JSON.stringify(all.map(r => [r.title, r.content.beats?.length, r.image_url])));
  check(`${name}: the sheet says so`, (await p.locator('.sk-sheet').innerText()).includes('We saved “Six Part Story” to your library.'));
  await p.screenshot({ path: `${SHOTS}/code-done-${name}.png` });
  if (name === 'iphone') {
    check('the code and address were what was sent', sent[0]?.email === 'someone@example.com' && sent[0]?.token === '123456' && sent[0]?.type === 'email');
    check('keyboard focus stays in the sheet', await p.evaluate(() => !!document.activeElement?.closest('.sk-sheet')));
    await p.getByRole('button', { name: 'Done' }).click();
    check('Done returns to the story', await p.locator('.sk-sheet').count() === 0 && await p.getByText('The End').isVisible());
    await p.getByRole('button', { name: /make another/i }).click();
    await p.waitForTimeout(1000);
    check('"Make another" leaves the saved copy alone', (await rows()).length === 1 && (await slotOf(p)) === null);
    await open(p);
    check('still signed in, and still one copy, after a reload', (await rows()).length === 1 && await p.locator('.sk-cover-card-live', { hasText: 'Six Part Story' }).count() === 1);
  }
  await ctx.close();
}

console.log('\n"MAKE ANOTHER STORY" AFTER ASKING FOR THE EMAIL');
await wipe();
{
  const ctx = await context();
  const p = await finishedStoryInTheApp(ctx);
  const deletes = [];
  p.on('request', r => { if (r.url().includes('/api/delete-illustration')) deletes.push(r.url()); });
  await askForCode(p);
  await p.getByRole('button', { name: 'Close' }).click();
  await p.getByRole('button', { name: /make another/i }).click();
  await p.waitForTimeout(500);
  check('the story is still on the device', (await slotOf(p))?.interactive?.title === 'Six Part Story');
  check('and so is its picture', deletes.length === 0);
  await ctx.addCookies(cookies());
  const link = await ctx.newPage();
  await open(link);
  check('the email link then saves it', (await rows()).length === 1 && (await noteText(link)).includes('Six Part Story'));
  await ctx.close();
}
{
  const ctx = await context();
  const p = await finishedStoryInTheApp(ctx);
  await p.getByRole('button', { name: 'Not now' }).click();
  await p.getByRole('button', { name: /make another/i }).click();
  await p.waitForTimeout(500);
  check('without asking for the email, it stays too', (await slotOf(p))?.interactive?.title === 'Six Part Story');
  await ctx.close();
}

console.log('\nLEFT THE STORY FIRST, SIGNED IN AFTERWARDS (UAT 2026-12-19)');
for (const [name, leave] of [['"Back to setup"', /back to setup/i], ['"Make another story"', /make another/i]]) {
  await wipe();
  const ctx = await context();
  let p, title;
  if (name.includes('Make another')) {
    p = await finishedStoryInTheApp(ctx);
    await p.getByRole('button', { name: 'Not now' }).click();
    title = 'Six Part Story';
  } else {
    await ctx.route('**/auth/v1/otp*', r => r.fulfill({ json: {} }));
    p = await guest(ctx, HALF_READ);
    await open(p);
    await p.getByRole('button', { name: /continue/i }).first().click();
    await p.locator('.story-reader-story').waitFor({ state: 'visible' });
    title = HALF_READ.title;
  }
  const deletes = [];
  p.on('request', r => { if (r.url().includes('/api/delete-illustration')) deletes.push(r.url()); });
  await p.getByRole('button', { name: leave }).first().click();
  await p.waitForTimeout(500);
  check(`${name}: the picture is not deleted`, deletes.length === 0);
  await p.evaluate(() => window.next.router.push('/library'));
  await p.waitForURL('**/library');
  await askForCode(p);
  await acceptCode(ctx);
  await p.locator('#sk-signin-code').fill('123456');
  await p.getByRole('button', { name: 'Sign in', exact: true }).click();
  await p.waitForURL('**/create');
  await note(p).waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  const all = await rows();
  check(`${name}: signing in from the Library saves it`, all.length === 1 && all[0].title === title && (await noteText(p)).includes(title), `${all.length} rows, note "${await noteText(p)}"`);
  await ctx.close();
}

console.log('\nTHE EMAIL ASKED FOR ON ANOTHER SCREEN, THEN THE STORY FINISHED');
await wipe();
{
  const ctx = await context();
  await ctx.route('**/auth/v1/otp*', r => r.fulfill({ json: {} }));
  const p = await guest(ctx, HALF_READ);
  await open(p, '/library');
  await askForCode(p);
  await open(p);
  await p.getByRole('button', { name: /continue/i }).first().click();
  await p.locator('.story-reader-story').waitFor({ state: 'visible' });
  await p.getByRole('button', { name: /back to setup/i }).first().click();
  await p.waitForTimeout(500);
  check('the story is still on the device', (await slotOf(p))?.title === HALF_READ.title);
  await ctx.close();
}

console.log('\nTHE CODE WORKS BUT THE SAVE FAILS');
await wipe();
{
  const ctx = await context({ expectErrors: true });
  const p = await finishedStoryInTheApp(ctx);
  await askForCode(p);
  await acceptCode(ctx);
  await ctx.route('**/rest/v1/stories*', r => r.request().method() === 'POST' ? r.abort() : r.fallback());
  await p.locator('#sk-signin-code').fill('123456');
  await p.getByRole('button', { name: 'Sign in', exact: true }).click();
  await p.waitForTimeout(4000);
  check('the sheet says the story is not saved yet', (await p.locator('.sk-sheet').count()) === 1 && (await p.locator('.sk-sheet').innerText()).includes("couldn't save this story just yet"));
  await ctx.unroute('**/rest/v1/stories*');
  await open(p);
  check('the next visit saves it', (await rows()).length === 1 && (await noteText(p)).includes('Six Part Story'));
  await ctx.close();
}

console.log('\nTHE CODE, TYPED IN THE LIBRARY OR SETTINGS');
for (const from of ['/library', '/settings']) {
  await wipe();
  const ctx = await context();
  await ctx.route('**/auth/v1/otp*', r => r.fulfill({ json: {} }));
  await acceptCode(ctx);
  const p = await guest(ctx, HALF_READ);
  await open(p, from);
  await askForCode(p);
  await p.locator('#sk-signin-code').fill('12345678');
  await p.getByRole('button', { name: 'Sign in', exact: true }).click();
  await p.waitForURL('**/create');
  await note(p).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  check(`${from}: lands on Home with the story saved`, (await rows()).length === 1 && (await noteText(p)).includes('The Half-Read Dragon'), await noteText(p));
  await ctx.close();
}

console.log('\nSIGNING OUT');
{
  // Its own session: signing out revokes it, and the cases above share theirs.
  const ctx = await context();
  await ctx.addCookies(cookies(await signIn()));
  const p = await guest(ctx, HALF_READ);
  await open(p);
  await open(p, '/settings');
  await p.getByRole('button', { name: /^sign out$/i }).click();
  await p.waitForTimeout(2000);
  const before = (await rows()).length;
  check('the device copy is gone', (await slotOf(p)) === null);
  await open(p);
  check('the library is untouched', before > 0 && (await rows()).length === before);
  await ctx.close();
}

await browser.close();
await wipe();
const noisy = errs.filter(e => !/favicon|React DevTools/i.test(e));
check('no console errors', noisy.length === 0, noisy.slice(0, 3).join(' | '));
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
