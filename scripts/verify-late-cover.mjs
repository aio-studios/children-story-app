// A cover picture that arrives after you leave the story still ends up on that story, or is deleted if
// the story no longer exists. Covers cost money, and take long enough that people do leave.
//
// DESTRUCTIVE: deletes every story belonging to TEST_USER_EMAIL. Throwaway account, dev project only.
//
// Free: the AI and picture-deleting routes are answered from here. Takes under a minute: every case
// has its own browser profile and story title, so they run side by side.
//
//   npm run dev  &&  node scripts/verify-late-cover.mjs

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

const session = await (await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
  method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: env.TEST_USER_EMAIL, password: env.TEST_USER_PASSWORD }),
})).json();
if (!session.access_token) throw new Error('sign-in failed: ' + JSON.stringify(session));
const auth = { apikey: KEY, Authorization: `Bearer ${session.access_token}` };
const wipe = () => fetch(`${URL_}/rest/v1/stories?id=neq.00000000-0000-0000-0000-000000000000`,
  { method: 'DELETE', headers: { ...auth, Prefer: 'return=minimal' } });
const rowsTitled = async t => (await fetch(`${URL_}/rest/v1/stories?select=*&title=eq.${encodeURIComponent(t)}`, { headers: auth })).json();
const cookies = createChunks(`sb-${ref}-auth-token`, 'base64-' + stringToBase64URL(JSON.stringify({
  access_token: session.access_token, token_type: session.token_type, expires_in: session.expires_in,
  expires_at: session.expires_at ?? Math.floor(Date.now() / 1000) + session.expires_in, refresh_token: session.refresh_token, user: session.user,
}))).map(c => ({ name: c.name, value: c.value, domain: 'localhost', path: '/', httpOnly: false, secure: false, sameSite: 'Lax' }));

const { chromium, devices } = await import(REPO + '/node_modules/playwright/index.mjs');
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PROSE = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}. Ember the dragon warmed the mountain while the village slept.`).join('\n\n');
const pause = ms => new Promise(r => setTimeout(r, ms));
const gate = () => { let open; const wait = new Promise(r => (open = r)); return { wait, open }; };

// One browser profile that has just created `name`, with its cover still being painted.
async function start(name, { signedIn = false, interactive = false } = {}) {
  const ctx = await browser.newContext({ ...devices['iPhone 12 Pro'] });
  if (signedIn) await ctx.addCookies(cookies);
  const covers = [gate(), gate()], stories = [gate(), gate()], deleted = [];
  stories[0].open();
  const url = n => `https://example.public.blob.vercel-storage.com/story-covers/${name.replaceAll(' ', '-')}-${n}.png`;
  let story = 0, cover = 0, page = 0;
  await ctx.route('**/story-covers/**', r => r.fulfill({ contentType: 'image/png', body: PIXEL }));
  await ctx.route('**/api/generate-story', async r => {
    const n = story++;
    await stories[n].wait;
    await r.fulfill({ json: { title: n ? `${name} redone` : name, story: `${name} ${n}. ${PROSE}` } });
  });
  await ctx.route('**/api/story-step', r => r.fulfill({ json: { title: name, beatText: `${name}, page ${++page}.`, choices: ['Go on', 'Rest'], isEnding: false } }));
  await ctx.route('**/api/generate-illustration', async r => {
    const n = cover++;
    await covers[n].wait;
    await r.fulfill({ json: { imageUrl: url(n) } }).catch(() => {});
  });
  await ctx.route('**/api/delete-illustration', r => { deleted.push(r.request().postDataJSON().url); return r.fulfill({ json: { ok: true } }); });

  const p = await ctx.newPage();
  p.setDefaultTimeout(20_000);
  await p.goto(APP + '/create', { waitUntil: 'networkidle' });
  await p.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await p.locator('.sk-gtile').first().click();
  for (let i = 0; i < 2; i++) { await pause(700); await p.locator('.sk-deck-go').click(); }
  await pause(500);
  if (interactive) await p.getByLabel('Make it interactive').click();
  await p.getByRole('button', { name: 'Create story' }).click();
  await p.locator(interactive ? '.ir-continue' : '.story-reader-story').waitFor();
  await pause(signedIn ? 1500 : 300);
  return {
    p, ctx, deleted, url,
    menu: async item => {
      await p.locator('[aria-label="Open menu"]').dispatchEvent('click');
      await p.locator('nav[aria-label="Main menu"]').getByText(item, { exact: true }).click();
      await pause(700);
    },
    resume: async () => { await p.locator('.sk-chero').getByRole('button').or(p.locator('button.sk-chero')).first().click(); await pause(700); },
    backToSetup: async () => { await p.getByRole('button', { name: /back to setup/i }).first().evaluate(el => el.click()); await pause(700); },
    regenerate: async () => { await p.getByRole('button', { name: /regenerate/i }).evaluate(el => el.click()); await pause(700); },
    nextPage: async () => { await p.locator('.ir-continue').click(); await pause(1500); },
    paint: async n => { covers[n].open(); await pause(signedIn ? 2000 : 900); },
    write: async n => { stories[n].open(); await p.getByRole('heading', { name: `${name} redone` }).first().waitFor(); await pause(signedIn ? 1500 : 500); },
    slot: () => p.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null'), SLOT),
    shown: () => p.locator('img[src*="story-covers"]').count(),
  };
}

const results = [];
async function scenario(name, options, run) {
  const out = [];
  const check = (n, ok, extra = '') => out.push([ok, n, extra]);
  let s;
  try {
    s = await start(name, options);
    await run(s, check);
  } catch (error) {
    out.push([false, 'ran to the end', error.message.split('\n')[0]]);
    await s?.p.screenshot({ path: `${SHOTS}/late-cover-error-${name.replaceAll(' ', '-')}.png` }).catch(() => {});
  }
  await s?.ctx.close();
  results.push([name, out]);
}

const guest = {}, guestInteractive = { interactive: true }, member = { signedIn: true }, memberInteractive = { signedIn: true, interactive: true };
const cases = [
  ['Guest stays', guest, async (s, check) => {
    await s.paint(0);
    check('the cover shows and is kept', (await s.shown()) === 1 && (await s.slot()).imageUrl === s.url(0));
  }],
  ['Guest goes Home', guest, async (s, check) => {
    await s.menu('Home'); await s.paint(0);
    check('the story still gets its cover', (await s.slot()).imageUrl === s.url(0));
    await s.resume();
    check('and shows it on Continue', (await s.shown()) === 1);
    check('nothing is deleted', s.deleted.length === 0, s.deleted.join());
  }],
  ['Guest interactive goes Home', guestInteractive, async (s, check) => {
    await s.menu('Home'); await s.paint(0);
    check('the story still gets its cover', (await s.slot()).imageUrl === s.url(0));
  }],
  ['Guest comes back early', guest, async (s, check) => {
    await s.menu('Home'); await s.resume(); await s.paint(0);
    check('the cover appears when it is ready', (await s.shown()) === 1);
    await s.p.screenshot({ path: SHOTS + '/late-cover-resumed.png' });
  }],
  ['Guest interactive comes back early', guestInteractive, async (s, check) => {
    await s.menu('Home'); await s.resume(); await s.paint(0);
    check('the cover appears when it is ready', (await s.shown()) === 1);
    await s.nextPage();
    const slot = await s.slot();
    check('and the next page keeps it', slot.imageUrl === s.url(0) && slot.interactive.beats.length === 2);
  }],
  ['Guest goes back to setup', guest, async (s, check) => {
    await s.backToSetup(); await s.paint(0);
    check('the story still gets its cover', (await s.slot()).imageUrl === s.url(0));
  }],
  ['Guest starts a new story', guest, async (s, check) => {
    await s.menu('New story'); await s.paint(0);
    check('the old one still gets its cover', (await s.slot()).imageUrl === s.url(0));
  }],
  ['Guest opens the Library', guest, async (s, check) => {
    await s.menu('Home'); await s.p.getByRole('button', { name: 'Library', exact: true }).first().click(); await s.p.waitForURL('**/library'); await s.paint(0);
    check('the story still gets its cover', (await s.slot()).imageUrl === s.url(0));
  }],
  ['Guest regenerates and the cover lands first', guest, async (s, check) => {
    await s.regenerate(); await s.paint(0); await s.write(1);
    check('the replaced story’s cover is deleted', s.deleted.join() === s.url(0), s.deleted.join());
    check('and is not on the new story', (await s.slot()).imageUrl === undefined && (await s.shown()) === 0);
  }],
  ['Guest regenerates and the cover lands last', guest, async (s, check) => {
    await s.regenerate(); await s.write(1); await s.paint(0);
    check('the replaced story’s cover is deleted', s.deleted.join() === s.url(0), s.deleted.join());
    check('and is not on the new story', (await s.slot()).imageUrl === undefined && (await s.shown()) === 0);
    await s.paint(1);
    check('the new story gets its own', (await s.slot()).imageUrl === s.url(1) && (await s.shown()) === 1);
  }],
  ['Member goes Home', member, async (s, check) => {
    await s.menu('Home'); await s.paint(0);
    const rows = await rowsTitled('Member goes Home');
    check('the library copy gets the cover', rows.length === 1 && rows[0].image_url === s.url(0), rows[0]?.image_url);
    check('nothing is deleted', s.deleted.length === 0);
  }],
  ['Member interactive comes back early', memberInteractive, async (s, check) => {
    await s.menu('Home'); await s.resume(); await s.paint(0); await s.nextPage();
    const rows = await rowsTitled('Member interactive comes back early');
    check('the library copy keeps the cover and the new page', rows.length === 1 && rows[0].image_url === s.url(0) && rows[0].content.beats.length === 2, JSON.stringify([rows[0]?.image_url, rows[0]?.content.beats.length]));
  }],
  ['Member goes back to setup', member, async (s, check) => {
    await s.backToSetup(); await s.paint(0);
    const rows = await rowsTitled('Member goes back to setup');
    check('the library copy gets the cover', rows[0]?.image_url === s.url(0), rows[0]?.image_url);
    check('the Continue card stays gone', (await s.slot()) === null);
  }],
  ['Member regenerates and the cover lands last', member, async (s, check) => {
    await s.regenerate(); await s.write(1); await s.paint(0);
    const rows = await rowsTitled('Member regenerates and the cover lands last redone');
    check('the replaced story’s cover is deleted', s.deleted.join() === s.url(0), s.deleted.join());
    check('and is not on the new story', rows.length === 1 && rows[0].image_url === null, rows[0]?.image_url);
  }],
  ['Member has a bad connection', member, async (s, check) => {
    let failed = 0;
    await s.ctx.route('**/rest/v1/stories*', r => r.request().method() === 'PATCH' && r.request().postData().includes('story-covers') && !failed++ ? r.abort() : r.fallback());
    await s.menu('Home'); await s.paint(0); await pause(2500);
    const rows = await rowsTitled('Member has a bad connection');
    check('saving the cover is tried again', failed > 0 && rows[0]?.image_url === s.url(0), `${failed} ${rows[0]?.image_url}`);
  }],
];

await wipe();
// A few at a time, so a slow laptop doesn't turn into a failed check.
const queue = [...cases];
await Promise.all(Array.from({ length: 5 }, async () => { while (queue.length) await scenario(...queue.shift()); }));
await browser.close();
await wipe();

let pass = 0, fail = 0;
for (const [name] of cases) {
  console.log('\n' + name.toUpperCase());
  for (const [ok, n, extra] of results.find(r => r[0] === name)[1]) {
    if (ok) pass++; else fail++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : ' ' + extra}`);
  }
}
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
