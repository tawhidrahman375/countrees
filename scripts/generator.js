#!/usr/bin/env node
// Programmatic SEO generator. Reads data/seo-pages.csv, writes geo/<slug>.html, appends the URLs to sitemap.xml and marks the rows built.
//
//   node scripts/generator.js              auto: the ramp below picks how many pages to build
//   node scripts/generator.js --count 5    build exactly 5
//   node scripts/generator.js --rebuild    rewrite the pages already built, after a template change. CSV and sitemap are not touched.
//   node scripts/generator.js --dry-run    show which rows would be built, write nothing
//   node scripts/generator.js --no-git     write files but do not commit or push
//   node scripts/generator.js --note "text"  add a note to the log line
//
// Safe to run twice: a row is only picked while built is "false", and sitemap URLs are only added if they are not already there.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CSV = path.join(ROOT, 'data', 'seo-pages.csv');
const SITEMAP = path.join(ROOT, 'sitemap.xml');
const GEO = path.join(ROOT, 'geo');
const LOG = path.join(ROOT, 'logs', 'seo-log.md');
const ORIGIN = 'https://countrees.org';                   // the apex is the canonical host
const POSTHOG = 'https://cdn.jsdelivr.net/npm/posthog-js@1.435.8/dist/array.no-external.js';
const POSTHOG_SRI = 'sha256-Ix1bB81g0mbQm2fVzrrsU0UAkHaO6uVIPNVah0xI2ek=';   // keep in step with index.html and the CSP in vercel.json
const DIFFICULTY = {
  easy: 'Easy. Most players find it on the first try once they know the surrounding region.',
  medium: 'Medium. Players usually get the region right but need a second look to pick the correct country.',
  hard: 'Hard. Even strong players miss it, so expect to learn it by playing it more than once.'
};

// ---- CSV (RFC 4180: quoted fields, doubled quotes, commas and newlines inside quotes) ----
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const csvField = v => '"' + String(v).replace(/"/g, '""') + '"';
function readRows() {
  const [head, ...body] = parseCsv(fs.readFileSync(CSV, 'utf8'));
  return { head, rows: body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || '']))) };
}
function writeRows(head, rows) {
  fs.writeFileSync(CSV, head.join(',') + '\n' + rows.map(r => head.map(h => csvField(r[h])).join(',')).join('\n') + '\n');
}

// ---- helpers ----
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ldJson = o => JSON.stringify(o, null, 2).replace(/</g, '\\u003c');           // a "</script>" inside a value can never close the block
const asset = file => `/${file}?v=${crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex').slice(0, 8)}`;
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// 3 to 5 internal links: countries named in this row's confusion text first, then the same region, then any other row.
function related(row, all) {
  const others = all.filter(r => r.slug !== row.slug);
  const named = others.filter(r => row.common_confusion.includes(r.country));
  const region = others.filter(r => r.region === row.region && !named.includes(r));
  const rest = others.filter(r => !named.includes(r) && !region.includes(r));
  return [...named, ...region, ...rest].slice(0, 5);
}

function page(r, all) {
  const url = `${ORIGIN}/geo/${r.slug}`;
  const faqs = [1, 2, 3].map(n => ({ q: r[`faq_${n}_q`], a: r[`faq_${n}_a`] })).filter(f => f.q && f.a);
  const modes = r.game_modes.split(',').map(s => s.trim()).filter(Boolean);
  const desc = `Test your knowledge of ${r.country} with our free geography game. Find it on the map, guess facts, and compete. Play now on Countrees.`;
  const faqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) };
  const gameLd = { '@context': 'https://schema.org', '@type': 'VideoGame', name: 'Countrees', url: ORIGIN, description: 'Geography game platform. Find countries on the map, guess capitals, beat the clock.', genre: 'Educational', gamePlatform: 'Web Browser' };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(r.country)} Geography Quiz Game | Countrees</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Countrees">
<meta property="og:title" content="${esc(r.country)} Geography Game | Countrees">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${ORIGIN}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" type="image/png" href="/icon-192.png" sizes="192x192">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700&family=Figtree:wght@400;600;700&family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="${asset('tokens.css')}">
<link rel="stylesheet" href="${asset('site.css')}">
<link rel="stylesheet" href="${asset('geo.css')}">
<script type="application/ld+json">
${ldJson(faqLd)}
</script>
<script type="application/ld+json">
${ldJson(gameLd)}
</script>
<script src="${POSTHOG}" integrity="${POSTHOG_SRI}" crossorigin="anonymous" defer></script>
</head>
<body class="legal">
<main class="lp">
  <div class="lp-top"><a class="wordmark" href="/">Countrees</a><a class="slink" href="/">Back to the game</a></div>

  <h1>Play the ${esc(r.country)} Geography Game</h1>
  <p class="meta">${esc(r.region)} &middot; Capital ${esc(r.capital)} &middot; Difficulty ${esc(r.difficulty)}</p>

  <section>
    <h2>About ${esc(r.country)}</h2>
    <p>${esc(r.country)} is in ${esc(r.region)}. Its capital is ${esc(r.capital)} and it has a population of about ${esc(r.population)}. It is ${esc(r.fun_stat)}.</p>
    <ul class="geo-facts">
      <li><b>Capital</b>${esc(r.capital)}</li>
      <li><b>Population</b>${esc(r.population)}</li>
      <li><b>Region</b>${esc(r.region)}</li>
    </ul>
  </section>

  <section>
    <h2>${esc(r.country)} on the Map</h2>
    <p>${esc(r.map_difficulty_reason)}</p>
    <p>${esc(cap(r.common_confusion))}.</p>
  </section>

  <section class="geo-cta">
    <p><b>Put ${esc(r.country)} to the test.</b> Modes that use it: ${esc(modes.join(', '))}.</p>
    <a href="/?src=seo&amp;country=${esc(r.slug)}" class="cta-button" data-cta>Play ${esc(r.country)} on Countrees: Free</a>
  </section>

  <section>
    <h2>How Hard Is ${esc(r.country)} to Find?</h2>
    <p>${esc(DIFFICULTY[r.difficulty] || cap(r.difficulty) + '.')}</p>
    <p>${esc(r.map_difficulty_reason)}</p>
  </section>

  <section class="geo-faq">
    <h2>Frequently Asked Questions</h2>
${faqs.map(f => `    <h3>${esc(f.q)}</h3>\n    <p>${esc(f.a)}</p>`).join('\n')}
  </section>

  <section>
    <h2>Related Countries</h2>
    <ul class="geo-related">
${related(r, all).map(x => `      <li><a href="/geo/${esc(x.slug)}">${esc(x.country)} geography game</a></li>`).join('\n')}
    </ul>
  </section>
</main>
<footer id="siteFooter"></footer>
<script src="${asset('site-config.js')}"></script>
<script src="${asset('site.js')}"></script>
<script src="${asset('analytics.js')}"></script>
<script src="${asset('js/geo-analytics.js')}"></script>
</body>
</html>
`;
}

// ---- sitemap ----
function addToSitemap(slugs) {
  let xml = fs.readFileSync(SITEMAP, 'utf8');
  const day = new Date().toISOString().slice(0, 10);
  const fresh = slugs.filter(s => !xml.includes(`<loc>${ORIGIN}/geo/${s}</loc>`));
  if (!fresh.length) return;
  const entries = fresh.map(s => `  <url>\n    <loc>${ORIGIN}/geo/${s}</loc>\n    <lastmod>${day}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>\n`).join('');
  fs.writeFileSync(SITEMAP, xml.replace('</urlset>', entries + '</urlset>'));
}

// ---- run ----
const START = Date.now();
const HEADER = '# Format: date | built | total | tier | remaining | errors | skipped | sitemap | duration | commit | pages [| note]';
const REQUIRED = ['country', 'slug', 'capital', 'population', 'region', 'fun_stat', 'difficulty', 'map_difficulty_reason', 'common_confusion', 'game_modes'];

// A row with a missing field cannot be built (error). A row whose unique text is too short is thin content: skipped on purpose, not an error.
function check(r) {
  const missing = REQUIRED.filter(k => !r[k]);
  if (missing.length) return { error: `missing ${missing.join(', ')}` };
  if (!DIFFICULTY[r.difficulty]) return { error: `bad difficulty "${r.difficulty}"` };
  if (!/^[a-z0-9-]+$/.test(r.slug)) return { error: 'bad slug' };
  const faqs = [1, 2, 3].filter(n => r[`faq_${n}_q`] && r[`faq_${n}_a`]).length;
  if (r.map_difficulty_reason.length < 80 || r.common_confusion.length < 80 || faqs < 3) return { skip: 'thin content' };
  return {};
}

function countSitemap() { return (fs.readFileSync(SITEMAP, 'utf8').match(/<url>/g) || []).length; }

// Keep the one-line format description at the top of the log, creating the file or prepending it if it is missing.
function ensureLogHeader() {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  if (!fs.existsSync(LOG)) return fs.writeFileSync(LOG, HEADER + '\n');
  const text = fs.readFileSync(LOG, 'utf8');
  if (!text.startsWith('# Format:')) fs.writeFileSync(LOG, HEADER + '\n' + text);
}

function main() {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run'), noGit = args.includes('--no-git');
  const ci = args.indexOf('--count');
  const override = ci >= 0 ? parseInt(args[ci + 1], 10) : null;
  if (ci >= 0 && !(override > 0)) { console.error('--count needs a positive number'); process.exit(1); }
  const ni = args.indexOf('--note');
  const note = ni >= 0 ? String(args[ni + 1] || '').trim() : '';
  if (ni >= 0 && !note) { console.error('--note needs some text'); process.exit(1); }

  const { head, rows } = readRows();
  const builtCount = rows.filter(r => r.built === 'true').length;
  const todo = rows.filter(r => r.built === 'false');

  if (args.includes('--rebuild')) {
    const live = rows.filter(r => r.built === 'true');
    if (!dry) live.forEach(r => fs.writeFileSync(path.join(GEO, `${r.slug}.html`), page(r, live)));
    return console.log(`${dry ? 'would rebuild' : 'rebuilt'} ${live.length} pages`);
  }

  function getDailyCount() {
    if (builtCount < 70) return 3;
    if (builtCount < 140) return 10;
    return 20;
  }
  const tier = [3, 10, 20].indexOf(getDailyCount()) + 1;
  const count = override || getDailyCount();

  // Walk the waiting rows until `count` pages are chosen. Skipped and errored rows do not use up the count, but they stay "false" and are retried next run.
  const batch = [], skipped = [], errors = [];
  for (const r of todo) {
    if (batch.length >= count) break;
    const c = check(r);
    if (c.error) { errors.push({ slug: r.slug || r.country || '?', why: c.error }); console.log(`  error ${r.slug || r.country}: ${c.error}`); }
    else if (c.skip) { skipped.push(r.slug); console.log(`  skip ${r.slug}: ${c.skip}`); }
    else batch.push(r);
  }
  console.log(`${builtCount} built, ${todo.length} waiting, ${override ? 'override' : 'ramp'} count ${count}, building ${batch.length}`);
  batch.forEach(r => console.log(`  ${dry ? 'would build' : 'build'} geo/${r.slug}.html (${r.country})`));

  // Pages are written one at a time so one bad row cannot stop the rest.
  const done = [];
  if (!dry && batch.length) {
    fs.mkdirSync(GEO, { recursive: true });
    const live = rows.filter(x => x.built === 'true' || batch.includes(x));       // only link to pages that exist
    for (const r of batch) {
      try { fs.writeFileSync(path.join(GEO, `${r.slug}.html`), page(r, live)); done.push(r); }
      catch (e) { errors.push({ slug: r.slug, why: e.message }); console.log(`  error ${r.slug}: ${e.message}`); }
    }
    addToSitemap(done.map(r => r.slug));
    done.forEach(r => { r.built = 'true'; });
    writeRows(head, rows);
  }
  const built = dry ? batch : done;

  // One line per run, for the next session to read instead of parsing the CSV. The commit hash is only known after the commit.
  function line(hash) {
    const day = new Date().toISOString().slice(0, 10);
    return [day, `built: ${built.length}`, `total: ${builtCount + (dry ? 0 : built.length)}`, `tier: ${tier}`,
      `remaining: ${todo.length - (dry ? 0 : built.length)}`,
      `errors: ${errors.length}${errors.length ? ` (${errors.map(e => e.slug).join(', ')})` : ''}`,
      `skipped: ${skipped.length}`, `sitemap: ${countSitemap()}`, `duration: ${Math.round((Date.now() - START) / 1000)}s`,
      `commit: ${hash}`, `pages: ${built.map(r => r.slug).join(', ')}`, ...(note ? [`note: ${note}`] : [])].join(' | ');
  }
  if (dry) return console.log(`would log: ${line('dry-run')}`);
  if (!batch.length && !skipped.length && !errors.length) return;            // nothing was attempted: no log line
  function log(hash) { ensureLogHeader(); fs.appendFileSync(LOG, line(hash) + '\n'); }

  if (!done.length) { log('none'); return; }
  if (noGit) { log('none'); return console.log('--no-git: files written, nothing committed'); }
  // Add only the files this script owns. A blanket "git add -A" would sweep up unrelated work in the tree.
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, stdio: 'inherit' });
  git('add', 'data/seo-pages.csv', 'sitemap.xml', 'geo');
  git('commit', '-m', `SEO: add ${done.length} country pages`);
  log(execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim());
  git('add', 'logs/seo-log.md');
  git('commit', '-m', 'SEO: log run');
  git('push');
}
main();
