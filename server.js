const express = require("express");
const path = require("path");
const app = express();
const KEY = process.env.API_FOOTBALL_KEY;
const DEEP = process.env.DEEP_STATS !== "false"; // corners/cards cost extra API calls
const BASE = "https://v3.football.api-sports.io";
const cache = new Map();

async function api(p, q) {
  const url = BASE + p + "?" + new URLSearchParams(q);
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < 6 * 3600e3) return hit.d;
  const r = await fetch(url, { headers: { "x-apisports-key": KEY } });
  if (!r.ok) throw new Error("API-Football returned " + r.status);
  const j = await r.json();
  if (j.errors && !Array.isArray(j.errors) && Object.keys(j.errors).length)
    throw new Error(Object.values(j.errors).join(" "));
  cache.set(url, { t: Date.now(), d: j.response });
  return j.response;
}

async function findTeam(name) {
  const res = await api("/teams", { search: name });
  if (!res.length) throw new Error('Team not found: "' + name + '"');
  const exact = res.find(t => t.team.name.toLowerCase() === name.toLowerCase());
  return (exact || res[0]).team;
}

const num = v => (v == null ? 0 : parseInt(v, 10) || 0);

async function teamForm(team) {
  const fx = (await api("/fixtures", { team: team.id, last: 6 }))
    .filter(f => f.fixture.status.short === "FT")
    .sort((a, b) => b.fixture.timestamp - a.fixture.timestamp);
  let gf = 0, ga = 0;
  const form = fx.map(f => {
    const home = f.teams.home.id === team.id;
    const a = home ? f.goals.home : f.goals.away, b = home ? f.goals.away : f.goals.home;
    gf += a; ga += b;
    const opp = home ? f.teams.away.name : f.teams.home.name;
    return (a > b ? "W" : a < b ? "L" : "D") + " " + a + "-" + b + " " + (home ? "vs " : "at ") + opp;
  });
  const n = fx.length || 1;
  let corners = null, cards = null;
  if (DEEP && fx.length) {
    const stats = await Promise.all(fx.slice(0, 5).map(f =>
      api("/fixtures/statistics", { fixture: f.fixture.id, team: team.id }).catch(() => [])));
    let c = 0, y = 0, k = 0;
    stats.forEach(s => {
      const list = (s[0] && s[0].statistics) || [];
      if (!list.length) return;
      k++;
      list.forEach(x => {
        if (x.type === "Corner Kicks") c += num(x.value);
        if (x.type === "Yellow Cards" || x.type === "Red Cards") y += num(x.value);
      });
    });
    if (k) { corners = c / k; cards = y / k; }
  }
  const reg = fx.find(f => /regular season/i.test(f.league.round)) || fx[0];
  let standing = null;
  if (reg) {
    try {
      const st = await api("/standings", { league: reg.league.id, season: reg.league.season });
      const rows = st[0].league.standings.flat();
      const row = rows.find(r => r.team.id === team.id);
      if (row) standing = { league: reg.league.name, rank: row.rank, points: row.points,
        played: row.all.played, gd: row.goalsDiff };
    } catch (e) {}
  }
  return { id: team.id, name: team.name, form, gf: gf / n, ga: ga / n, corners, cards, standing };
}

const pm = (k, l) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
const cdf = (k, l) => { let s = 0; for (let i = 0; i <= k; i++) s += pm(i, l); return s; };

function model(h, a, h2hAvg) {
  const adv = 1.1;
  let lh = ((h.gf + a.ga) / 2) * adv, la = ((a.gf + h.ga) / 2) / Math.sqrt(adv);
  if (h2hAvg > 0) { const k = Math.sqrt((h2hAvg * 0.3 + (lh + la) * 0.7) / (lh + la || 1)); lh *= k; la *= k; }
  const P = {}, add = (k, x) => (P[k] = (P[k] || 0) + x), scores = [];
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
    const p = pm(i, lh) * pm(j, la), t = i + j;
    scores.push({ s: i + "-" + j, p });
    add(i > j ? "h" : i < j ? "a" : "d", p);
    [1, 2, 3].forEach(x => add(t > x ? "o" + x + "5" : "u" + x + "5", p));
    add(i && j ? "bt" : "nb", p);
  }
  if (h.corners != null && a.corners != null) {
    const tc = h.corners + a.corners;
    [8, 9, 10, 11].forEach(t => { const u = cdf(t, tc); P["c" + t + "5"] = 1 - u; P["k" + t + "5"] = u; });
  }
  if (h.cards != null && a.cards != null) {
    const ty = h.cards + a.cards;
    [3, 4].forEach(t => { const u = cdf(t, ty); P["y" + t + "5"] = 1 - u; P["z" + t + "5"] = u; });
  }
  scores.sort((x, y) => y.p - x.p);
  return { P, lh, la, scores: scores.slice(0, 5) };
}

const LABEL = { h: "Home win", d: "Draw", a: "Away win", o15: "Over 1.5 goals", u15: "Under 1.5 goals",
  o25: "Over 2.5 goals", u25: "Under 2.5 goals", o35: "Over 3.5 goals", u35: "Under 3.5 goals",
  bt: "Both teams score", nb: "Not both teams score" };
[8, 9, 10, 11].forEach(t => { LABEL["c" + t + "5"] = "Corners over " + t + ".5"; LABEL["k" + t + "5"] = "Corners under " + t + ".5"; });
[3, 4].forEach(t => { LABEL["y" + t + "5"] = "Cards over " + t + ".5"; LABEL["z" + t + "5"] = "Cards under " + t + ".5"; });

function parseOdds(resp) {
  const o = {};
  const bets = (resp[0] && resp[0].bookmakers[0] && resp[0].bookmakers[0].bets) || [];
  bets.forEach(b => b.values.forEach(v => {
    const x = parseFloat(v.odd);
    if (b.id === 1) o[{ Home: "h", Draw: "d", Away: "a" }[v.value]] = x;
    if (b.id === 5) { const m = /^(Over|Under) ([123])\.5$/.exec(v.value); if (m) o[(m[1] === "Over" ? "o" : "u") + m[2] + "5"] = x; }
    if (b.id === 8) o[v.value === "Yes" ? "bt" : "nb"] = x;
  }));
  return o;
}

app.get("/api/analyze", async (req, res) => {
  try {
    if (!KEY) throw new Error("API_FOOTBALL_KEY is not set on the server.");
    const hn = (req.query.home || "").trim(), an = (req.query.away || "").trim();
    if (hn.length < 3 || an.length < 3) throw new Error("Enter two team names (3+ letters each).");
    const [ht, at] = await Promise.all([findTeam(hn), findTeam(an)]);
    const [h, a, h2hRaw, next] = await Promise.all([
      teamForm(ht), teamForm(at),
      api("/fixtures/headtohead", { h2h: ht.id + "-" + at.id, last: 10 }),
      api("/fixtures", { team: ht.id, next: 10 }).catch(() => [])
    ]);
    const h2h = h2hRaw.filter(f => f.fixture.status.short === "FT");
    const h2hAvg = h2h.length ? h2h.reduce((s, f) => s + f.goals.home + f.goals.away, 0) / h2h.length : 0;
    let hw = 0, aw = 0, dr = 0;
    h2h.forEach(f => { const w = f.teams.home.winner ? f.teams.home.id : f.teams.away.winner ? f.teams.away.id : 0;
      w === ht.id ? hw++ : w === at.id ? aw++ : dr++; });
    const fx = next.find(f => f.teams.home.id === ht.id && f.teams.away.id === at.id);
    let injuries = { home: [], away: [] }, odds = {}, notes = [], advice = null;
    if (fx) {
      const [inj, od, pr] = await Promise.all([
        api("/injuries", { fixture: fx.fixture.id }).catch(() => []),
        api("/odds", { fixture: fx.fixture.id }).catch(() => []),
        api("/predictions", { fixture: fx.fixture.id }).catch(() => [])]);
      inj.forEach(i => (i.team.id === ht.id ? injuries.home : injuries.away).push(i.player.name + " (" + i.player.reason + ")"));
      odds = parseOdds(od);
      if (pr[0]) advice = pr[0].predictions.advice;
    } else notes.push("No upcoming fixture with these teams in this home/away order was found, so injuries and odds are not shown. Check the order of the teams.");
    const m = model(h, a, h2hAvg);
    const markets = Object.keys(m.P).map(k => ({ key: k, label: LABEL[k], p: m.P[k], odds: odds[k] || null,
      edge: odds[k] ? m.P[k] * odds[k] - 1 : null }));
    const top5 = markets.filter(x => x.p < 0.95 && x.p > 0.4).sort((x, y) => y.p - x.p).slice(0, 5);
    const withOdds = top5.filter(x => x.edge != null).sort((x, y) => y.edge - x.edge);
    const best = withOdds[0] && withOdds[0].edge > 0 ? withOdds[0] : top5[0];
    res.json({ home: h, away: a, fixture: fx ? { date: fx.fixture.date, league: fx.league.name, venue: fx.fixture.venue.name } : null,
      h2h: { played: h2h.length, homeWins: hw, awayWins: aw, draws: dr, avgGoals: h2hAvg,
        last: h2h.slice(0, 5).map(f => f.fixture.date.slice(0, 10) + " " + f.teams.home.name + " " + f.goals.home + "-" + f.goals.away + " " + f.teams.away.name) },
      injuries, expected: { lh: m.lh, la: m.la, corners: h.corners != null && a.corners != null ? h.corners + a.corners : null,
        cards: h.cards != null && a.cards != null ? h.cards + a.cards : null },
      scores: m.scores, markets, top5, best, advice, notes });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.use(express.static(path.join(__dirname, "public")));
app.listen(process.env.PORT || 3000, () => console.log("Running"));
