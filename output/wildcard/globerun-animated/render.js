'use strict';
// Globe run, animated: "What if <country> became 100 times bigger", every border moving out the same distance, until it leaves Earth.
//   node render.js                         full video for Russia
//   node render.js --run russia --plan     compute and print the plan (distances, multipliers), no render
//   node render.js --stills 5,20,40        save those moments as JPEGs in work/ and stop
//   node render.js --frames 120            only the first N frames
//   node render.js --run usa --audio take.wav   use a finished voiceover (needs take.sync.json beside it) instead of the SAPI voice
// Pipeline: the page builds the geometry (a geodesic distance field from the home country) and returns the plan; script.js writes the narration from the plan and
// synthesises it; the timeline comes from the real voice durations; Playwright then draws every frame (t = i / 30 s) and pipes it to ffmpeg; audio.js mixes the sound.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createRequire } = require('module');
const { CFG, RUNS } = require('./config');
const Script = require('./script');
const Audio = require('./audio');

const REPO = path.resolve(__dirname, '..', '..', '..');
const { chromium } = createRequire(path.join(__dirname, '..', 'package.json'))('playwright');
const NM = path.join(REPO, 'output', 'lost_signal', 'node_modules');
const WORK = path.join(__dirname, 'work'), FLAGS = path.join(WORK, 'flags');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; }, flag = n => process.argv.includes('--' + n);
const FILES = {
  '/scene.html': path.join(__dirname, 'scene.html'), '/config.js': path.join(__dirname, 'config.js'),
  '/lib/d3-array.min.js': path.join(NM, 'd3-array/dist/d3-array.min.js'), '/lib/d3-geo.min.js': path.join(NM, 'd3-geo/dist/d3-geo.min.js'),
  [CFG.endCard.og]: path.join(REPO, 'og-image.png'), '/lib/topojson-client.min.js': path.join(NM, 'topojson-client/dist/topojson-client.min.js'), '/world.json': path.join(NM, 'world-atlas/countries-50m.json'),
};
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

async function flagFile(iso) {   // public flag images, cached; only the two-letter code is sent
  const f = path.join(FLAGS, iso + '.png'); if (fs.existsSync(f)) return f; fs.mkdirSync(FLAGS, { recursive: true });
  const r = require('child_process').spawnSync('curl', ['-sf', '-m', '30', '--retry', '3', '-o', f, `https://flagcdn.com/w320/${iso}.png`]);   // node's own fetch times out on this network, curl does not
  if (r.status !== 0 || !fs.existsSync(f) || fs.statSync(f).size < 100) { try { fs.unlinkSync(f); } catch (e) {} throw new Error('flag download failed: ' + iso); } return f;
}

(async () => {
  const run = RUNS[arg('run', 'russia')], limit = arg('frames') ? Number(arg('frames')) : null;
  fs.mkdirSync(WORK, { recursive: true });
  const server = http.createServer((req, rsp) => {
    const u = decodeURIComponent(req.url.split('?')[0]), file = u.startsWith('/flags/') ? path.join(FLAGS, path.basename(u)) : FILES[u === '/' ? '/scene.html' : u];
    if (!file || !fs.existsSync(file)) { rsp.writeHead(404); return rsp.end(); }
    rsp.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(file).pipe(rsp);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port;
  const browser = await chromium.launch({ args: ['--force-color-profile=srgb'] });
  try {
    const page = await (await browser.newContext({ viewport: { width: CFG.W, height: CFG.H }, deviceScaleFactor: 1 })).newPage();
    page.on('pageerror', e => console.error('page error:', e.message)); page.on('console', m => { if (m.type() === 'error') console.error('console:', m.text()); });
    await page.goto(`http://127.0.0.1:${port}/scene.html`);
    console.log('building geometry (distance field)...'); const t0 = Date.now();
    const plan = await page.evaluate(k => window.geoInit(k), run.key);
    console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    fs.writeFileSync(path.join(WORK, 'plan.json'), JSON.stringify(plan, null, 1));
    const fmt = x => (x / 1e6).toFixed(2) + 'M km2';
    console.log(`${run.name}: area ${fmt(plan.A0)} (exact polygon ${fmt(plan.homeExact)}), land ${fmt(plan.landTotal)}, surface ${fmt(plan.surface)}`);
    console.log(`  all land = x${plan.landMult.toFixed(2)}, whole Earth = x${plan.surfaceMult.toFixed(2)}`);
    plan.beats.forEach(b => console.log(`  ${b.name.padEnd(13)} ${b.d.toFixed(0).padStart(6)} km  x${b.mult.toFixed(2)}`));
    Object.entries(plan.ms).forEach(([m, d]) => console.log(`  x${m} at ${d.toFixed(0)} km`));
    console.log(`  corner of land left at ${plan.dCorner.toFixed(0)} km (${(plan.cornerLeftSouthShare * 100).toFixed(0)}% of what is left lies south of 60S); all land at ${plan.dLand.toFixed(0)} km`);
    console.log(`  farthest land cell: ${plan.farLand.lat.toFixed(1)}, ${plan.farLand.lon.toFixed(1)} at ${plan.farLand.d.toFixed(0)} km; ${run.lastLand.name} at ${plan.lastLand.d.toFixed(0)} km; matches: ${plan.lastLand.farLandMatches}`);
    console.log(`  farthest ocean cell: ${plan.farSea.lat.toFixed(1)}, ${plan.farSea.lon.toFixed(1)} at ${plan.farSea.d.toFixed(0)} km; ${run.lastDrop.name} at ${plan.lastDrop.d.toFixed(0)} km`);
    if (flag('plan')) return;

    let opts = {};
    if (arg('audio')) {   // a finished voiceover take: looked up as given, then next to this file, then in the repo root; its timings come from <name>.sync.json beside it
      const given = arg('audio'), take = [path.resolve(given), path.join(__dirname, given), path.join(REPO, given)].find(f => fs.existsSync(f));
      if (!take) throw new Error('--audio file not found: ' + given);
      const syncFile = take.replace(/\.wav$/i, '') + '.sync.json'; if (!fs.existsSync(syncFile)) throw new Error('no sync file next to the take: ' + syncFile);
      opts = { take, sync: JSON.parse(fs.readFileSync(syncFile, 'utf8')) }; console.log('voiceover: ' + take);
    }
    const { tl, vo } = await Script.build(run, plan, WORK, opts);
    console.log(`${tl.total.toFixed(1)} s, ${tl.frames} frames; drop wording matches Point Nemo: ${tl.dropOk}`);
    tl.order.forEach(k => console.log(`  ${tl.at[k].t0.toFixed(1).padStart(5)}  ${tl.at[k].say}`));
    const isos = [...new Set([...run.beats.map(b => b.iso), ...(run.flagDraw && run.flagDraw !== 'us' ? [run.iso] : [])])]; for (const iso of isos) await flagFile(iso);
    await page.evaluate(([t, i]) => window.setTimeline(t, i), [tl, isos]);

    if (arg('stills')) {
      for (const t of arg('stills').split(',').map(Number)) { const b64 = await page.evaluate(i => window.frameJpeg(i, 0.9), Math.round(t * CFG.FPS)), f = path.join(WORK, `still-${t}.jpg`); fs.writeFileSync(f, Buffer.from(b64, 'base64')); console.log('wrote', f); }
      return;
    }
    const wav = path.join(WORK, 'audio.wav'); console.log('mixing audio...'); Audio.writeWav(wav, Audio.make(tl, vo, run));
    const silent = path.join(WORK, 'video.mp4'), out = path.join(__dirname, `globerun-${run.key}-x${CFG.GOAL}.mp4`);
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(CFG.FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
      '-vf', 'scale=in_range=pc:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-r', String(CFG.FPS), '-movflags', '+faststart', '-an', silent], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((res, rej) => { ff.on('exit', c => c === 0 ? res() : rej(new Error('ffmpeg exited ' + c))); ff.stdin.on('error', () => {}); });
    const frames = limit ? Math.min(limit, tl.frames) : tl.frames, s0 = Date.now();
    for (let i = 0; i < frames; i++) {
      const b64 = await page.evaluate(i => window.frameJpeg(i, 0.93), i);
      if (!ff.stdin.write(Buffer.from(b64, 'base64'))) await new Promise(r => ff.stdin.once('drain', r));
      if (i % 30 === 0) process.stdout.write(`\r  frame ${i}/${frames}  ${((Date.now() - s0) / 1000).toFixed(0)}s`);
    }
    process.stdout.write('\n'); ff.stdin.end(); await done;
    await new Promise((res, rej) => spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', silent, '-i', wav, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out], { stdio: 'inherit' }).on('exit', c => c === 0 ? res() : rej(new Error('mux failed'))));
    const caption = tl.ending.ocean
      ? `${Script.cap1(run.name)} ×${CFG.GOAL} 😱 ×${CFG.GOAL} lands in the oceans… and the whole Earth is ${run.name} at ×${Math.round(plan.surfaceMult)}! Which country next? 👇\n`
      : tl.ending.reached
      ?`${Script.cap1(run.name)} ×${CFG.GOAL} 😱 The whole planet is gone at ×${Math.round(plan.surfaceMult)}… and ×${CFG.GOAL} only lands ${tl.ending.pct}% of the way across ${tl.ending.planetName}! Which country next? 👇\n`
      : `${run.name} ×${CFG.GOAL} 😱 The whole planet is gone at ×${Math.round(plan.surfaceMult)}… and it still has ${Math.round(CFG.GOAL - plan.surfaceMult)} to go! Which country next? 👇\n`;
    fs.writeFileSync(out.replace(/\.mp4$/, '.txt'), caption);
    console.log('wrote', path.relative(process.cwd(), out) || out);
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
