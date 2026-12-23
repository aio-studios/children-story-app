// Verifies that interactive stories safety-check everything a child can see or a parent typed:
// the custom setup on the opening page, and the title, text and choices of every page.
//
// Free: it starts its own app copy pointed at a fake Claude, so no real AI is called. The fake safety
// checker calls anything containing UNSAFE unsafe, and records what it was asked to check.
//
//   node scripts/verify-interactive-safety.mjs     (stop any running `npm run dev` first)

import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3199;

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log('  PASS  ' + name); } else { fail++; console.log('  FAIL  ' + name + ' ' + extra); }
};

// ---- Fake Claude ----
const GOOD_PAGE = { title: 'Nice title', beatText: 'Nice page', choices: ['Go left', 'Go right', 'Nap'], isEnding: false };
let page = GOOD_PAGE, checked = [], written = 0, checkerDown = false;
const ai = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d)).on('end', () => {
    const body = JSON.parse(raw);
    let out;
    if (body.system.includes('safety classifier')) {
      const text = body.messages[0].content;
      checked.push(text);
      if (checkerDown) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{}'); }
      out = { safe: !text.includes('UNSAFE') };
    } else {
      written++;
      out = page;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'msg_fake', type: 'message', role: 'assistant', model: 'fake', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
});
await new Promise((resolve) => ai.listen(0, '127.0.0.1', resolve));

// ---- The app, pointed at it ----
const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', String(PORT)], {
  cwd: REPO,
  env: { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${ai.address().port}`, ANTHROPIC_API_KEY: 'fake' },
});
let appLog = '';
app.stdout.on('data', (d) => (appLog += d));
app.stderr.on('data', (d) => (appLog += d));

const PRESET = {
  genre: { type: 'preset', genreId: 'adventure' }, character: { type: 'preset', characterId: 'finn' },
  length: 'quick', readingLevel: 'toddler', tone: 'funny', lesson: { type: 'preset', lessonId: 'kindness' },
};
const custom = (text) => ({ ...PRESET, lesson: { type: 'custom', text } });

let ip = 0;
async function step({ selections = PRESET, beats = [], action = { kind: 'continue' }, returns = {}, down = false }) {
  page = { ...GOOD_PAGE, ...returns };
  checked = []; written = 0; checkerDown = down;
  const res = await fetch(`http://localhost:${PORT}/api/story-step`, {
    method: 'POST',
    // A new made-up address each time, so the rate limit never gets in the way.
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.0.0.${++ip}` },
    body: JSON.stringify({ story: { title: beats.length ? 'Nice title' : '', selections, beats }, action }),
  });
  return { status: res.status, body: await res.json(), checked, written };
}

try {
  let up = false;
  for (let i = 0; i < 60 && !up && app.exitCode === null; i++) {
    up = await fetch(`http://localhost:${PORT}/api/story-step`, { method: 'POST', body: '{' }).then(() => true, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) throw new Error('the app did not start:\n' + appLog);

  console.log('What the parent typed in setup');
  let r = await step({ selections: custom('a story about cocaine') });
  check('a blocked word is refused', r.status === 400, `got ${r.status}`);
  check('...before the story writer is called', r.written === 0);
  check('...and the message points at the custom entry', /custom entry/.test(r.body.error ?? ''), r.body.error);
  r = await step({ selections: custom('UNSAFE in a subtle way') });
  check('the AI checker can refuse it too', r.status === 400 && r.written === 0, `got ${r.status}`);
  for (const [name, selections] of Object.entries({
    'custom world': { ...PRESET, genre: { type: 'custom', text: 'UNSAFE' }, character: { type: 'custom', name: 'a', traits: 'b', description: 'c' } },
    'custom hero': { ...PRESET, character: { type: 'custom', name: 'a', traits: 'UNSAFE', description: 'c' } },
  })) {
    r = await step({ selections });
    check(`a ${name} is checked`, r.status === 400 && r.written === 0, `got ${r.status}`);
  }
  r = await step({ selections: custom('sharing toys') });
  check('a harmless custom entry still works', r.status === 200, `got ${r.status}`);
  r = await step({ selections: custom('sharing toys'), down: true });
  check('if the checker is down, nothing is written', r.status === 502 && r.written === 0, `got ${r.status}`);

  console.log('What the child sees');
  r = await step({ returns: { title: 'UNSAFE' } });
  check('an unsafe title is refused', r.status === 400, `got ${r.status}`);
  r = await step({ returns: { choices: ['Go left', 'UNSAFE', 'Nap'] } });
  check('an unsafe choice is refused', r.status === 400, `got ${r.status}`);
  r = await step({ beats: ['One.'], returns: { choices: ['Go left', 'UNSAFE', 'Nap'] } });
  check('...on later pages too', r.status === 400, `got ${r.status}`);
  r = await step({ returns: { beatText: 'UNSAFE' } });
  check('unsafe page text is refused', r.status === 400, `got ${r.status}`);

  console.log('Nothing else changed');
  r = await step({});
  check('a normal opening page works', r.status === 200 && r.body.choices?.length === 3 && r.body.title === 'Nice title');
  check('...with one safety check, as before', r.checked.length === 1, `got ${r.checked.length}`);
  r = await step({ beats: ['One.'], selections: custom('kill time') });
  check('a story already under way is not cut off by its setup', r.status === 200, `got ${r.status}`);
  check('...or by its title, which was checked when it was written', !r.checked.some((t) => t.includes('Nice title')));
  r = await step({ beats: ['One.'], action: { kind: 'freeText', text: 'find a gun' } });
  check('a blocked written direction is still refused', r.status === 400 && /another direction/.test(r.body.error ?? ''), r.body.error);
  r = await step({ beats: ['One.'], action: { kind: 'choice', text: 'UNSAFE' } });
  check('an unsafe picked direction is still refused', r.status === 400 && r.written === 0, `got ${r.status}`);
  r = await step({ beats: ['1', '2', '3', '4', '5'], returns: { choices: ['UNSAFE'] } });
  check('choices the ending hides are not held against it', r.status === 200 && r.body.isEnding === true && r.body.choices.length === 0, `got ${r.status}`);
} finally {
  app.kill();
  ai.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
