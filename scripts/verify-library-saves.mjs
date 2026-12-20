// Saved stories survive failures, second tabs and signing out (found in the #92 Step 12 review).
//
// DESTRUCTIVE: deletes every story belonging to TEST_USER_EMAIL. Throwaway account, dev project only.
//
// Free: the AI routes are answered from here. Takes about 2 minutes, half of it waiting for the sign-in
// library to give up when offline.
//
//   npm run dev  &&  node scripts/verify-library-saves.mjs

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

// No AI call can get out, whatever a case forgets to answer.
async function signedIn(options) {
  const ctx = await context(options);
  await ctx.route('**/api/{generate-story,generate-illustration,story-step,delete-illustration}', r => r.fulfill({ status: 500, json: { error: 'Blocked by the test' } }));
  await ctx.addCookies(cookies());
  return ctx;
}
// From Home, through the setup steps, to "Create story".
async function createStory(p, fromHome = true) {
  if (fromHome) {
    await p.getByRole('button', { name: /^create$/i }).first().click();
    await p.waitForTimeout(700);
  }
  const create = p.getByRole('button', { name: /create story/i }).first();
  for (let i = 0; i < 3 && !(await create.count()); i++) {
    await p.getByRole('button', { name: /continue/i }).first().click();
    await p.waitForTimeout(900);
  }
  await create.click();
}
async function seed(row) {
  const res = await fetch(`${URL_}/rest/v1/stories`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ user_id: session.user.id, selections, opened: true, ...row }),
  });
  if (!res.ok) throw new Error('seed failed: ' + await res.text());
  return (await res.json())[0];
}
const { title: FORK_TITLE, selections: _, ...FORK } = INTERACTIVE.interactive;
const seedInteractive = (title, firstPage) => seed({ mode: 'interactive', title, content: { ...FORK, beats: [firstPage, 'Page two.'] } });
const step = n => ({ title: 'x', beatText: `New page ${n}.`, choices: ['Go on', 'Go back'], isEnding: false });
const next = async p => { await p.locator('.ir-continue').click(); await p.waitForTimeout(1500); };

console.log('\nREGENERATE FAILS, THEN A DIFFERENT STORY');
await wipe();
{
  const ctx = await signedIn({ expectErrors: true });
  const answers = [
    { json: { title: 'First Story', story: 'First. ' + PROSE } },
    { status: 500, json: { error: 'Oops' } },
    { json: { title: 'Second Story', story: 'Second. ' + PROSE } },
  ];
  await ctx.route('**/api/generate-story', r => r.fulfill(answers.shift()));
  const p = await ctx.newPage();
  await open(p);
  await createStory(p);
  await p.locator('.story-reader-story').waitFor();
  await p.waitForTimeout(2000);
  await p.getByRole('button', { name: /regenerate/i }).click();
  await p.getByRole('button', { name: /back to setup/i }).click();
  await p.waitForTimeout(700);
  await createStory(p, false);
  await p.locator('.story-reader-story').waitFor();
  await p.waitForTimeout(2500);
  const titles = (await rows()).map(r => r.title).sort().join();
  check('both stories are in the library', titles === 'First Story,Second Story', titles);
  await ctx.close();
}

console.log('\nONE SAVE FAILS WHILE READING');
await wipe();
{
  const row = await seedInteractive(FORK_TITLE, 'Ember found a door in the hill.');
  const ctx = await signedIn({ expectErrors: true });
  let n = 0, failing = false;
  await ctx.route('**/api/story-step', r => r.fulfill({ json: step(++n) }));
  await ctx.route('**/rest/v1/stories*', r => failing && r.request().method() === 'PATCH' ? r.abort() : r.fallback());
  const p = await ctx.newPage();
  await open(p, `/create?story=${row.id}`);
  failing = true;
  await next(p);
  check('the failed page really is missing', (await rows())[0].content.beats.length === 2);
  failing = false;
  await next(p);
  check('the next page brings the library up to date', (await rows())[0].content.beats.length === 4, `${(await rows())[0].content.beats.length}`);
  failing = true;
  await next(p);
  failing = false;
  await p.waitForTimeout(10_000);
  check('with no next page, it is tried again by itself', (await rows())[0].content.beats.length === 5, `${(await rows())[0].content.beats.length}`);
  await ctx.close();
}

console.log('\nTWO TABS, TWO STORIES');
await wipe();
{
  const a = await seedInteractive('Story A', 'A begins.');
  const b = await seedInteractive('Story B', 'B begins.');
  const ctx = await signedIn();
  let n = 0;
  await ctx.route('**/api/story-step', r => r.fulfill({ json: step(++n) }));
  const tab1 = await ctx.newPage();
  await open(tab1, `/create?story=${a.id}`);
  const tab2 = await ctx.newPage();
  await open(tab2, `/create?story=${b.id}`);
  await next(tab1);
  const slot = await slotOf(tab1);
  check('the device copy does not mix the two', slot.interactive.title === 'Story A' && slot.id !== b.id, `${slot.interactive.title} with ${slot.id === b.id ? 'B' : 'another'} id`);
  await open(tab1);
  await tab1.getByRole('button', { name: /continue/i }).first().click();
  await next(tab1);
  const all = await rows();
  const [rowA, rowB] = [a, b].map(({ id }) => all.find(r => r.id === id));
  check('story B is untouched', rowB?.title === 'Story B' && rowB.content.beats[0] === 'B begins.' && rowB.content.beats.length === 2, rowB?.title);
  check('story A has every page', rowA?.content.beats.length === 4, `${rowA?.content.beats.length}`);
  check('and neither was copied', all.length === 2, `got ${all.length}`);
  await ctx.close();
}

console.log('\nREGENERATING A HALF-READ STORY');
await wipe();
{
  const old = await seed({ mode: 'classic', title: 'Half Read', content: { story: PROSE }, progress: 0.4, time_spent: 12_000 });
  const ctx = await signedIn({ expectErrors: true });
  await ctx.route('**/api/generate-story', r => r.fulfill({ json: { title: 'Its Sequel', story: 'New. ' + PROSE } }));
  await ctx.route('**/rest/v1/stories*', async r => {
    if (r.request().method() === 'POST') await new Promise(done => setTimeout(done, 5000));
    await r.fallback();
  });
  const p = await ctx.newPage();
  await open(p, `/create?story=${old.id}`);
  await p.waitForTimeout(1000);
  // Clicked from the script, so the page isn't scrolled down to the button first.
  await p.getByRole('button', { name: /regenerate/i }).evaluate(el => el.click());
  await p.getByRole('heading', { name: 'Its Sequel' }).waitFor();
  await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await p.waitForTimeout(1500);
  await p.evaluate(() => window.scrollBy(0, -8));
  await p.waitForTimeout(7000);
  const all = await rows();
  const kept = all.find(r => r.id === old.id);
  check('the old story keeps its place', kept?.title === 'Half Read' && kept.progress < 0.6, `${kept?.progress}`);
  check('the new one is saved beside it', all.length === 2, `got ${all.length}`);
  await ctx.close();
}

console.log('\nSIGNING OUT WITH AN UNSAVED STORY, AND OFFLINE');
await wipe();
{
  const own = await signIn();
  const ctx = await signedIn({ expectErrors: true });
  await ctx.addCookies(cookies(own));
  await ctx.route('**/rest/v1/stories*', r => r.request().method() === 'POST' ? r.abort() : r.fallback());
  const p = await guest(ctx, HALF_READ);
  await open(p);
  await open(p, '/settings');
  const card = p.locator('.sk-set-card').first();
  check('Settings warns that signing out deletes it', (await card.innerText()).includes('“The Half-Read Dragon” isn’t in your library'.replace('’', "'")), await card.innerText());
  await p.screenshot({ path: SHOTS + '/step12-signout-warning.png' });

  await ctx.route('**/auth/v1/**', r => r.abort());
  await ctx.addCookies(cookies({ ...own, expires_at: Math.floor(Date.now() / 1000) - 60 }));
  await p.getByRole('button', { name: /^sign out$/i }).click();
  await p.getByText("You're still signed in").waitFor({ timeout: 45_000 }).catch(() => {});
  check('offline, it says you are still signed in', await p.getByText("You're still signed in").count() === 1);
  check('the button works again', await p.locator('.sk-set-signout').isEnabled().catch(() => false));
  check('and the story is still on the device', (await slotOf(p))?.title === HALF_READ.title);
  await p.screenshot({ path: SHOTS + '/step12-signout-offline.png' });
  await ctx.close();
}

console.log('\nASKING FOR ANOTHER CODE TOO SOON');
{
  const ctx = await context({ expectErrors: true });
  let status = 200;
  await ctx.route('**/auth/v1/otp**', r => r.fulfill({ status, json: status === 200 ? {} : { code: 429, msg: 'For security purposes, you can only request this after 10 seconds.' } }));
  const p = await ctx.newPage();
  await open(p, '/library');
  await p.locator('#sk-signin-email').fill('someone@example.com');
  await p.getByRole('button', { name: 'Send me a code' }).click();
  await p.locator('#sk-signin-code').waitFor();
  const label = await p.getByRole('button', { name: /send again/i }).innerText();
  check('"Send again" waits a full minute', /in (60|59|58)s/.test(label), label);
  status = 429;
  await open(p, '/library');
  await p.locator('#sk-signin-email').fill('someone@example.com');
  await p.getByRole('button', { name: 'Send me a code' }).click();
  await p.locator('.sk-signin-error').waitFor();
  check('being too quick is not blamed on the address', /Wait a minute/.test(await p.locator('.sk-signin-error').innerText()));
  await ctx.close();
}

await browser.close();
await wipe();
const noisy = errs.filter(e => !/favicon|React DevTools/i.test(e));
check('no console errors', noisy.length === 0, noisy.slice(0, 3).join(' | '));
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
