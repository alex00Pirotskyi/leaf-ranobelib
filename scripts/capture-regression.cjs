// Unit regressions for the shipped collector. Uses Node's VM and DOM-shaped
// fixtures, not a browser; live browser coverage remains a separate check.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const {execFileSync} = require('node:child_process');

const source = fs.readFileSync(path.join(__dirname,
  '../flutter_app/web/leaf-capture.js'), 'utf8');
new vm.Script(source);

function section(first, next) {
  const begin = source.indexOf(first);
  const end = source.indexOf(next, begin + first.length);
  assert(begin >= 0 && end > begin, `Collector function boundary missing: ${first}`);
  return source.slice(begin, end);
}
const sourceUrl = 'https://reader.example/chapter/one';
const first = sourceUrl;
const second = 'https://reader.example/chapter/two';
const last = 'https://reader.example/chapter/three';
function anchor(href, text, rel = '') {
  return {textContent: text, getAttribute: name =>
    ({href, rel, 'aria-label': '', title: ''}[name] || null)};
}
function documentWithLinks(anchors) {
  return {querySelectorAll: () => anchors};
}

function harness(extra = {}) {
  const sent = [], notes = [];
  const context = vm.createContext({
    URL, Uint8Array, TextEncoder, crypto: webcrypto,
    location: new URL(sourceUrl),
    MAX: 500, MIN_TEXT: 150, MAX_HTML: 600000, PACE_MS: 0, WAIT_RENDER_MS: 12000,
    sessionToken: 'session', LEAF_ORIGIN: 'https://alex00pirotskyi.github.io',
    job: null, index: 0, currentUrl: sourceUrl, captured: [], completed: false,
    busy: false, stopped: false, visited: new Set(), contentSignatures: new Set(),
    pendingDuplicate: null, allowDuplicateOnce: '',
    duplicateButton: {style: {display: 'none'}},
    offlineJob: null, window: {opener: {}},
    sleep: async () => {}, send: payload => sent.push(payload),
    status: message => notes.push(message), downloadJson: () => {},
    ...extra,
  });
  vm.runInContext(section('  const same =', '  const send =') +
    section('  function text(', '  function visible(') +
    section('  function findNext(', '  async function run(') +
    section('  async function run(', '  function downloadJson(') +
    section('  function acceptJob(', "  window.addEventListener('message'"), context);
  return {context, sent, notes};
}

const cases = [];
function test(name, fn) { cases.push({name, fn}); }

test('actual Dart-generated desktop and Safari bookmarklets compile', () => {
  const fixture = JSON.parse(execFileSync(process.env.LEAF_DART_BIN || 'dart',
    [path.join(__dirname, 'bookmarklet-fixture.dart')],
    {encoding: 'utf8', maxBuffer: 1024 * 1024}));
  for (const [name, url] of Object.entries(fixture)) {
    assert(url.startsWith('javascript:'), name);
    assert(!url.includes('\n'), 'Bookmark URL contains a raw line break');
    const script = decodeURIComponent(url.slice('javascript:'.length));
    assert(script.includes('// Fallback'), 'Fixture did not exercise line comments');
    new vm.Script(script, {filename: `${name}-bookmarklet.js`});
    if (name === 'generic') assert.equal(script, source);
    else assert(script.includes('Книга'), 'Cyrillic job metadata was lost');
  }
});

test('collector only permits HTTPS sites or same-origin local development', () => {
  const production = harness().context;
  const check = (context, url) => vm.runInContext('same(' + JSON.stringify(url) + ')', context);
  assert.equal(check(production, 'https://reader.example/chapter/two'), true);
  assert.equal(check(production, 'http://reader.example/chapter/two'), false);
  assert.equal(check(production, 'https://another.example/chapter/two'), false);
  const local = harness({location: new URL('http://127.0.0.1:8765/chapter/one')}).context;
  assert.equal(check(local, 'http://127.0.0.1:8765/chapter/two'), true);
  assert.equal(check(local, 'http://127.0.0.1:7777/chapter/two'), false);
  assert.equal(check(local, 'http://attacker.example/chapter/two'), false);
});

test('Next navigation ignores chapter menu and previous links', () => {
  const {context} = harness();
  const doc = documentWithLinks([
    anchor('/chapter/zero', 'Глава 0'),
    anchor('/chapter/one', 'Previous chapter', 'prev'),
    anchor('/chapter/two', 'Следующая глава', 'next'),
  ]);
  assert.equal(context.findNext(doc, first), second);
  assert.equal(context.findNext(documentWithLinks([
    anchor('/chapter/zero', 'Глава 0'), anchor('/chapter/two', 'Глава 2'),
  ]), first), null);
});

test('conflicting Next targets and a navigation loop halt', () => {
  const {context} = harness();
  assert.throws(() => context.findNext(documentWithLinks([
    anchor(second, 'Next'), anchor(last, 'Next'),
  ]), first), /Several different Next/);
  context.visited.add(second);
  assert.throws(() => context.findNext(documentWithLinks([
    anchor(second, 'Next', 'next'),
  ]), first), /already collected/);
});

test('same target in top and bottom navigation is accepted', () => {
  const {context} = harness();
  assert.equal(context.findNext(documentWithLinks([
    anchor(second, 'Next', 'next'), anchor(second + '#text', 'Next', 'next'),
  ]), first), second);
});

test('content signature includes full chapter, not just first 500 characters', async () => {
  const {context} = harness();
  const prefix = 'Same first paragraph. '.repeat(40);
  assert.notEqual(await context.contentSignature(prefix + 'one'),
    await context.contentSignature(prefix + 'two'));
});

function response(url, anchors = [], body) {
  const plain = body || `A complete chapter at ${url}. `.repeat(10);
  return {doc: documentWithLinks(anchors), result: {
    title: url.split('/').pop(), html: `<p>${plain}</p>`, plain,
  }};
}

test('a complete explicit range sends exactly ordered chapters and final URL', async () => {
  const {context, sent} = harness({fetchChapter: async url => response(url)});
  context.job = {token: 'session', start: first, end: last,
    urls: [first, second, last], max: 3};
  await context.run();
  assert.deepEqual(sent.filter(item => item.type === 'chapter').map(item => item.url),
    [first, second, last]);
  const done = sent.find(item => item.type === 'done');
  assert.equal(done.count, 3);
  assert.equal(done.lastUrl, last);
  assert.equal(context.completed, true);
});

test('duplicate chapter text fails without reporting a complete book', async () => {
  const {context, sent} = harness({fetchChapter: async url =>
    response(url, [], 'The same body on every response. '.repeat(20))});
  context.job = {token: 'session', start: first, end: last,
    urls: [first, second, last], max: 3};
  await context.run();
  assert.equal(context.index, 1);
  assert.equal(context.completed, false);
  assert.equal(sent.some(item => item.type === 'done'), false);
  assert.match(sent.find(item => item.type === 'halt').note, /identical book text/);
  assert.equal(context.duplicateButton.style.display, 'inline-block');
  assert.equal(context.pendingDuplicate.url, second);
});


test('explicit approval allows an intentional duplicate once, without hiding later duplicates', async () => {
  const {context, sent} = harness({fetchChapter: async url =>
    response(url, [], 'The same chapter text, deliberately repeated by the author. '.repeat(15))});
  context.job = {token: 'session', start: first, end: last,
    urls: [first, second, last], max: 3};
  await context.run();
  assert.equal(context.index, 1);
  assert.equal(context.pendingDuplicate.url, second);
  context.allowDuplicateOnce = second;
  await context.run();
  assert.equal(context.index, 2);
  assert.equal(context.pendingDuplicate.url, last);
  context.allowDuplicateOnce = last;
  await context.run();
  assert.equal(context.index, 3);
  assert.equal(context.completed, true);
  assert.equal(sent.filter(item => item.type === 'chapter').length, 3);
});

test('an opaque URL loop cannot produce a false successful EPUB', async () => {
  const {context, sent} = harness({fetchChapter: async url => response(url,
    [anchor(url === first ? second : first, 'Next', 'next')])});
  context.job = {token: 'session', start: first, end: last, urls: [], max: 500};
  await context.run();
  assert.equal(context.index, 2);
  assert.equal(sent.some(item => item.type === 'done'), false);
  assert.match(sent.find(item => item.type === 'halt').note, /already collected/);
});

test('missing Next and safety cap remain incomplete', async () => {
  for (const max of [1, 500]) {
    const {context, sent} = harness({fetchChapter: async url => response(url,
      max === 1 ? [anchor(second, 'Next', 'next')] : [])});
    context.job = {token: 'session', start: first, end: last, urls: [], max};
    await context.run();
    assert.equal(context.completed, false);
    assert.equal(sent.some(item => item.type === 'done'), false);
    assert.equal(sent.some(item => item.type === 'halt'), true);
  }
});

test('invalid or duplicate explicit URL plans are rejected before fetching', () => {
  const {context, notes} = harness();
  context.run = () => { throw Error('Should never run'); };
  for (const urls of [[first, second], [first, first, last],
    [first, 'https://different.example/two', last]]) {
    context.acceptJob({token: 'session', start: first, end: last,
      urls, max: 3, resumeFrom: 0});
    assert.match(notes.at(-1), /Invalid job configuration/);
    assert.equal(context.job, null);
  }
});

test('another job cannot reset a running collector', () => {
  const {context, notes} = harness();
  context.job = {token: 'existing'};
  context.busy = true;
  context.index = 2;
  context.acceptJob({token: 'new', start: first, end: last,
    urls: [first, second, last], max: 3, resumeFrom: 0});
  assert.equal(context.job.token, 'existing');
  assert.equal(context.index, 2);
  assert.match(notes.at(-1), /already running/);
});

test('resuming opaque navigation retains the next pending URL', () => {
  const {context} = harness();
  context.job = {token: 'session'};
  context.currentUrl = second;
  context.index = 1;
  context.captured = [{index: 0, url: first, signature: 'first'}];
  context.run = () => {};
  context.acceptJob({token: 'session', start: first, end: last,
    urls: [], max: 500, resumeFrom: 1});
  assert.equal(context.currentUrl, second);
  assert.equal(context.index, 1);
  assert.equal(context.captured.length, 1);
});

test('message bridge requires correct opener, origin and session token', () => {
  let listener;
  const opener = {};
  const {context} = harness({window: {opener,
    addEventListener: (_name, fn) => {listener = fn;}}});
  const accepted = [];
  context.acceptJob = job => accepted.push(job);
  vm.runInContext(section("  window.addEventListener('message'",
    '  window.__leafCaptureV2='), context);
  const data = {leaf: 2, type: 'job', token: 'session'};
  listener({origin: context.LEAF_ORIGIN, source: {}, data});
  listener({origin: 'https://attacker.example', source: opener, data});
  listener({origin: context.LEAF_ORIGIN, source: opener,
    data: {...data, token: 'wrong'}});
  assert.equal(accepted.length, 0);
  listener({origin: context.LEAF_ORIGIN, source: opener, data});
  assert.equal(accepted.length, 1);
});

test('the live page is checked for a challenge before extracting text', async () => {
  const {context} = harness({document: {},
    challenge: () => true,
    selectContent: () => {throw Error('Must not inspect challenge as a chapter');},
  });
  vm.runInContext(section('  async function waitForVisibleChapter(',
    '  function findNext('), context);
  await assert.rejects(context.fetchChapter(first), /Solve the site challenge/);
});

test('oversize chapters halt and are never silently shortened', () => {
  const clone = {innerHTML: 'x'.repeat(600001), textContent: 'Chapter text. '.repeat(20),
    querySelectorAll: () => []};
  const node = {textContent: clone.textContent, tagName: 'ARTICLE', isConnected: true,
    closest: () => null, querySelectorAll: () => [], cloneNode: () => clone};
  const doc = {body: node, querySelectorAll: () => [node], querySelector: () => null, title: 'Chapter'};
  const {context} = harness({selector: '', visible: () => true});
  vm.runInContext(section('  function selectContent(', '  function challenge('), context);
  assert.throws(() => context.selectContent(doc), /Nothing was truncated/);
});


// A DOM-shaped fixture with an explicit reader region and short paragraphs.
// No external source or copyrighted chapter is needed to exercise extraction.
function shortReaderFixture(lines, strong) {
  const plain = lines.join(' ');
  const parts = lines.map(textContent => ({textContent}));
  const clone = {
    textContent: plain,
    innerHTML: lines.map(s => '<p>' + s + '</p>').join(''),
    querySelectorAll: selector =>
      selector === 'p,li,blockquote,pre' ? parts : [],
  };
  const node = {
    textContent: plain, tagName: 'DIV', isConnected: true,
    closest: () => null, cloneNode: () => clone,
  };
  const doc = {
    body: node, title: 'Synthetic chapter',
    querySelectorAll: selector => strong && selector === '.reader-content' ? [node] : [],
    querySelector: () => null,
  };
  return {doc, clone};
}

test('short dialogue paragraphs qualify in a reader region, not an unmarked shell', () => {
  const lines = [
    'Where did the map lead?', 'To the old stone bridge.',
    'We should leave before dark.', 'Bring the lantern with us.',
    'Is there enough oil?', 'Yes, more than enough.',
    'Then let us follow the path.', 'We will be home by dawn.',
  ];
  const {context} = harness({selector: '', visible: () => true});
  vm.runInContext(section('  function selectContent(', '  function challenge('), context);
  const reader = shortReaderFixture(lines, true);
  const result = context.selectContent(reader.doc);
  assert.equal(result.html, reader.clone.innerHTML);
  assert.equal(result.paragraphCount, lines.length);
  assert.equal(context.selectContent(shortReaderFixture(lines, false).doc), null);
});

test('a late-rendered visible chapter is accepted without an extra fetch', async () => {
  let checks = 0;
  const expected = response(first).result;
  const {context} = harness({
    document: {}, challenge: () => false,
    selectContent: () => ++checks < 3 ? null : expected,
    fetch: () => { throw Error('Should wait for the visible document'); },
  });
  vm.runInContext(section('  async function waitForVisibleChapter(',
    '  function findNext('), context);
  const received = await context.fetchChapter(first);
  assert.equal(received.result, expected);
  assert.equal(received.mode, 'visible');
  assert(checks >= 4, 'Wait for two matching rendered snapshots');
});

test('a challenge appearing during the visible-reader wait stops capture', async () => {
  let checks = 0;
  const {context} = harness({
    document: {}, challenge: () => ++checks > 1,
    selectContent: () => null,
    fetch: () => { throw Error('Must not fetch after challenge'); },
  });
  vm.runInContext(section('  async function waitForVisibleChapter(',
    '  function findNext('), context);
  await assert.rejects(context.fetchChapter(first), /Solve the site challenge/);
});

test('a complete 500-chapter range is accepted and an oversized one is rejected', async () => {
  assert.match(source, /const MAX = 500;/);
  const urls = Array.from({length: 501}, (_, i) =>
    'https://reader.example/chapter/' + (i + 1));
  const {context, sent, notes} = harness({fetchChapter: async url => response(url)});
  const run = context.run;
  context.run = () => {};
  context.acceptJob({token: 'session', start: urls[0], end: urls[500],
    urls, max: 501, resumeFrom: 0});
  assert.match(notes.at(-1), /Invalid job configuration/);
  assert.equal(context.job, null);
  const allowed = urls.slice(0, 500);
  context.acceptJob({token: 'session', start: allowed[0], end: allowed.at(-1),
    urls: allowed, max: 500, resumeFrom: 0});
  assert.equal(context.job.urls.length, 500);
  context.run = run;
  await context.run();
  assert.equal(context.completed, true);
  assert.equal(sent.filter(item => item.type === 'chapter').length, 500);
  assert.equal(sent.find(item => item.type === 'done').lastUrl, allowed.at(-1));
});

test('reader structure: 55 paragraphs and Russian next link retain edition', () => {
  const lines = Array.from({length:55}, (_, i) => 'Синтетический абзац для проверки структуры главы номер ' + i);
  const {doc, clone} = shortReaderFixture(lines, false);
  const query = '[data-reader-content] .text-content';
  doc.querySelectorAll = q => q === query ? [doc.body] : [];
  const {context} = harness({selector:'',visible:()=>true});
  vm.runInContext(section('  function selectContent(', '  function challenge('), context);
  const result = context.selectContent(doc);
  assert.equal(result.html, clone.innerHTML);
  assert.equal(result.paragraphCount,55);
  const next = {textContent:'',getAttribute:k=>({href:'/read/v1/c2?bid=26858','aria-label':'Следующая глава'})[k]};
  assert.equal(context.findNext(documentWithLinks([next]),first),'https://reader.example/read/v1/c2?bid=26858');
});

test('reader that finishes rendering during fallback is recovered', async () => {
  let ready = false;
  const expected = response(first).result;
  const {context} = harness({document:{},challenge:()=>false,WAIT_RENDER_MS:1000,
    Date:{now:()=>ready ? 0 : 2000 * ++ticks},selectContent:doc=>ready ? expected : null,
    fetch:async()=>({url:first,ok:true,text:async()=>''}),
    DOMParser:class {parseFromString(){return {};}},
    loadFrame:async()=>{ready=true;return null;}});
  let ticks = 0;
  vm.runInContext(section('  async function waitForVisibleChapter(', '  function findNext('), context);
  assert.equal((await context.fetchChapter(first)).result,expected);
});

test('two known URLs load concurrently and commit in order', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const {context,sent} = harness({location:new URL('https://reader.example/other'),
    fetchChapter:async url => {
      if (url === first) await gate;
      if (url === second) release();
      return response(url);
    }});
  context.job = {token:'session',start:first,end:last,urls:[first,second,last],max:3};
  await context.run();
  assert.deepEqual(sent.filter(x=>x.type==='chapter').map(x=>x.url),[first,second,last]);
});

test('reader advances in place, ignores stale prose and excludes ads', async () => {
  let clock = 0, clicks = 0;
  const location = new URL('https://ranobelib.me/ru/test/read/v1/c1?bid=7');
  const target = location.href.replace('/c1','/c2');
  const link = {href:target,hasAttribute:()=>false,click(){clicks++; location.href=target;}};
  const stale = 'Original page. '.repeat(20);
  const fresh = 'New chapter & prose. '.repeat(20);
  const root = {querySelectorAll:()=>[
    {innerText:clock < 1200 ? stale : fresh,closest:()=>null},
    {innerText:'advert',closest:()=>true}]};
  const {context} = harness({location,visible:()=>true,challenge:()=>false,
    window:{addEventListener(){},removeEventListener(){}},
    document:{title:'Chapter',querySelector:q=>q==='h1'?null:root,querySelectorAll:()=>[link]},
    Date:{now:()=>clock},sleep:async ms=>{clock+=ms;}});
  vm.runInContext(section('  async function waitForVisibleChapter(', '  function findNext('), context);
  context.contentSignatures.add(await context.contentSignature(stale.trim()));
  const page = await context.fetchChapter(target);
  assert.equal(clicks,1);
  assert.equal(page.result.plain,fresh.trim());
  assert.match(page.result.html,/&amp;/);
  assert.doesNotMatch(page.result.html,/advert/);
});

test('slow loads use the interval while fast loads wait only the balance', async () => {
  let clock = 0;
  const starts = [];
  const {context} = harness({PACE_MS: 1200, Date: {now: () => clock},
    sleep: async ms => { clock += ms; },
    fetchChapter: async url => {
      starts.push(clock);
      clock += url === first ? 800 : 1600;
      return response(url);
    }});
  context.job = {token: 'session', start: first, end: last,
    urls: [first, second, last], max: 3};
  await context.run();
  assert.deepEqual(starts, [0, 1200, 2800]);
  assert.equal(context.completed, true);
});

(async () => {
  for (const {name, fn} of cases) {
    await fn();
    console.log('PASS', name);
  }
  console.log(`${cases.length} collector regressions passed.`);
})().catch(error => {console.error(error.stack || String(error)); process.exitCode = 1;});
