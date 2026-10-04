'use strict';
// Add a guest's local progress to an account, once. Everything in `guest` came from the browser's localStorage, which anyone can edit,
// so each part is checked against the game's own rules and capped (config.js). The subscriber flag and premium skins are never read.
const econ = require('./economy');
const cfg = require('./config');

const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.floor(econ.num(v))));
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n);

function boardKeys() {
  return Object.keys(econ.ECONOMY_CONFIG.boards).concat(['classic', 'capital', 'mystery', 'flag', 'shape', 'border', 'rank']);
}

// a best from the browser, checked and in the shape the economy stores, or null
function cleanBest(key, v) {
  const M = cfg.merge, V = econ.ECONOMY_CONFIG.validation, kind = (econ.ECONOMY_CONFIG.boards[key] || { kind: 'score' }).kind;
  if (kind === 'all') {
    if (!v || typeof v !== 'object') return null;
    const f = clampInt(v.f, 0, econ.catalogTotal), t = econ.num(v.t, -1);
    if (f < 1 || t < f * V.minSecondsPerCountry || t > 1e6) return null;
    return { value: { f, t, total: econ.catalogTotal }, probe: { found: f, time: t } };
  }
  if (kind === 'sd') {
    if (!v || typeof v !== 'object') return null;
    const r = clampInt(v.r, 0, M.maxSuddenDeathRounds), pts = clampInt(v.p, 0, r * V.maxScorePerRound);
    if (r < 1) return null;
    return { value: { r, p: pts }, probe: { cleared: r, score: pts } };
  }
  const n = Math.floor(econ.num(v));
  if (n < 1 || n > M.maxScoreBest) return null;
  return { value: n, probe: { score: n } };
}

function mergeGuest(p, guest, now) {
  const M = cfg.merge, E = econ.ECONOMY_CONFIG, V = E.validation, g = guest && typeof guest === 'object' ? guest : {};
  const out = { coins: 0, trophies: 0, bests: 0, skins: 0, streak: false, days: 0 };

  const coins = clampInt(g.coins, 0, M.maxCoins);
  if (coins > 0) out.coins = econ.awardCoins(p, coins, 'merge:guest');

  const known = {}; E.trophies.forEach(t => { known[t.id] = 1; });
  if (g.trophies && typeof g.trophies === 'object') {
    Object.keys(g.trophies).forEach(id => {
      if (!known[id] || p.trophies[id]) return;
      const ts = econ.num(g.trophies[id]);
      p.trophies[id] = ts > 0 && ts <= now ? Math.floor(ts) : now;
      out.trophies += 1;
    });
  }

  if (g.bests && typeof g.bests === 'object') {
    boardKeys().forEach(key => {
      if (!(key in g.bests)) return;
      const c = cleanBest(key, g.bests[key]);
      if (c && econ.isBetter(key, c.probe, p.bests[key] == null ? null : p.bests[key])) { p.bests[key] = c.value; out.bests += 1; }
    });
  }

  const gs = g.streak, maxDay = econ.shiftDay(econ.utcDay(now), V.dayToleranceDays);
  if (gs && typeof gs === 'object') {
    const longest = clampInt(gs.longest, 0, M.maxStreakDays), cur = clampInt(gs.current, 0, longest);
    if (longest > p.streak.longest) { p.streak.longest = longest; out.streak = true; }
    if (isDay(gs.lastDay) && gs.lastDay <= maxDay && (!p.streak.lastDay || gs.lastDay > p.streak.lastDay)) {
      p.streak.lastDay = gs.lastDay; p.streak.current = cur; p.streak.longest = Math.max(p.streak.longest, cur); out.streak = true;
    }
    Object.keys(E.streakRewards).forEach(k => { if (gs.claimed && gs.claimed[k] && !p.streak.claimed[k]) p.streak.claimed[k] = now; });   // never pay a reward twice
  }

  // today's daily result, so a player who played the daily as a guest cannot play it again on the account
  if (g.days && typeof g.days === 'object') {
    Object.keys(g.days).forEach(day => {
      if (!isDay(day) || day > maxDay || p.daily.days[day] || Object.keys(p.daily.days).length >= E.limits.days) return;
      const r = g.days[day] && g.days[day].run;
      if (!r || typeof r !== 'object' || !Array.isArray(r.rows) || r.rows.length > M.maxDayRows) return;
      const rows = r.rows.map(x => ({ name: str(x && x.name, M.maxNameLength), mode: str(x && x.mode, 16), pts: clampInt(x && x.pts, 0, V.maxScorePerRound), ok: !!(x && x.ok), time: Math.max(0, econ.num(x && x.time)) }));
      p.daily.days[day] = { run: { score: clampInt(r.score, 0, rows.length * V.maxScorePerRound), rows, ts: Math.min(now, Math.floor(econ.num(r.ts, now))) } };
      out.days += 1;
    });
  }

  // owned skins: only ones a player can buy with coins. Premium skins come from a live subscription and nothing else.
  if (Array.isArray(g.owned)) {
    g.owned.slice(0, 50).forEach(id => {
      const k = econ.skinById(id);
      if (k && k.tier === 'earnable' && p.owned.indexOf(id) < 0) { p.owned.push(id); out.skins += 1; }
    });
  }
  return out;
}

module.exports = { mergeGuest, cleanBest };
