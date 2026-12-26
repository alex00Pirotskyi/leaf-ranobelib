const assert = require('node:assert/strict');
const {test} = require('node:test');
const {candidateFor, scan, getVideo, findPage, videoResponse, readBytes, bookmarklet, VERSION} =
  require('../flutter_app/web/leaf-video.js');

const base = 'https://example.test/watch/episode';
const el = (attrs = {}, extra = {}) => ({
  getAttribute: key => attrs[key] ?? null,
  hasAttribute: key => Object.hasOwn(attrs, key),
  querySelectorAll: () => [],
  ...extra,
});
function doc(videos = [], anchors = []) {
  return {querySelectorAll: selector => selector === 'video' ? videos : anchors};
}
test('direct file detection preserves query and removes fragments', () => {
  assert.deepEqual(candidateFor('../movie.MP4?token=test#t=10', base), {
    url: 'https://example.test/movie.MP4?token=test', name:'movie.MP4', type:'video/mp4'
  });
  assert.equal(candidateFor('/stream/asset', base, 'video/webm').name, 'asset.webm');
  assert.equal(candidateFor('https://other.test/file.mov').type, 'video/quicktime');
  assert.equal(VERSION, '3.4');
  assert.match(bookmarklet(), /^javascript:/);
});
test('unsupported schemes, credentials, nonvideo files and playlists are rejected', () => {
  for (const value of ['javascript:alert(1)', 'blob:https://example.test/abc',
    'data:video/mp4,aaa', 'https://u:p@example.test/a.mp4',
    '/a.m3u8','/a.mpd','/a.m4s','/a.ts','/a.mp4?format=hls','/a.html',
    'http://other.test/video.mp4']) assert.equal(candidateFor(value, base), null, value);
  assert.equal(candidateFor('/a.mp4', base, 'audio/mp4'), null);
  assert.equal(candidateFor('/a.m3u8', base, 'video/mp4'), null);
});
test('scan finds explicit files and source variants once, excludes protected or blob players', () => {
  const video = el({src:'/a.mp4'}, {
    currentSrc:'https://example.test/a.mp4',
    querySelectorAll: () => [el({src:'/a.mp4',type:'video/mp4'}), el({src:'/b.webm',type:'video/webm'})]
  });
  const result = scan(doc([
    video, el({src:'/c.mp4'}, {mediaKeys:{}}),
    el({src:'/d.mp4'}, {currentSrc:'blob:https://example.test/x'}),
    el({src:'/e.mp4','data-drm':''}), el({src:'/f.m3u8'})
  ], [el({href:'/a.mp4'}), el({href:'/download.mov'}),el({href:'/other.html'})]), base);
  assert.deepEqual(result.map(c => c.name), ['a.mp4','b.webm','download.mov']);
});
test('direct link does not fetch the source page', async () => {
  const found = await findPage('https://example.test/a.mp4', () => {
    throw Error('Must not fetch direct video while searching');
  });
  assert.equal(found[0].name, 'a.mp4');
});
test('cross-origin download accepts video bytes and rejects HTML, playlists and failures', async () => {
  const c = candidateFor('https://example.test/a.mp4');
  const response = (type, status = 200) => new Response(Uint8Array.of(1,2,3), {status, headers:{'content-type':type}});
  assert.equal(videoResponse(response('video/mp4'), c), true);
  assert.equal(videoResponse(response('text/html'), c), false);
  assert.equal(videoResponse(response('application/vnd.apple.mpegurl'), c), false);
  assert.equal(videoResponse(response('video/mp4',403), c), false);
  assert.equal(videoResponse(response('video/mp4',206), c), false);
  const progress = [];
  const blob = await getVideo(c, n => progress.push(n), async () => response('video/mp4'));
  assert.equal(blob.type,'video/mp4');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())],[1,2,3]);
  assert.deepEqual(progress,[3]);
  await assert.rejects(getVideo(c, undefined, async () => response('text/html')), /not return a supported/);
});
test('buffer limit applies even with an absent or false content length', async () => {
  const response = new Response(Uint8Array.of(1,2,3,4), {headers:{'content-length':'1'}});
  await assert.rejects(readBytes(response, 3), /size limit/);
  await assert.rejects(readBytes(new Response('x', {headers:{'content-length':'999'}}), 3), /size limit/);
});
