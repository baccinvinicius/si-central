"use strict";
// Painel da Central SI Digital. Texto vindo do banco entra sempre como texto (textContent), nunca como HTML.

const $ = (s, root = document) => root.querySelector(s);
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const state = { clients: [], busca: "", id: null, tab: "geral", client: null, ads: {}, plat: "meta", filtro: "todos", camp: "", q: "", sort: { k: "spend", d: -1 }, pick: null, live: [] };

// ---------- Utilidades ----------
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, credentials: "same-origin", headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.erro || "Não foi possível concluir. Tente de novo.");
  return body;
}
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2800);
}
const nf = new Intl.NumberFormat("pt-BR");
const brl = (n, dec = 2) => (n === null || n === undefined ? "sem dado" : n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: dec, maximumFractionDigits: dec }));
const pct = (n) => (Number.isFinite(n) ? n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%" : "sem dado");
const dataBR = (d) => (d ? d.slice(0, 10).split("-").reverse().join("/") : "");
const STATUS = { ativo: "Ativo", pausado: "Pausado", encerrado: "Encerrado" };
function adStatus(s) {
  if (s === "ACTIVE") return ["Ativo", "on"];
  if (s === "WITH_ISSUES" || s === "PENDING_REVIEW" || s === "IN_PROCESS" || s === "PENDING_BILLING_INFO") return ["Com pendência", "warn"];
  if (s === "DISAPPROVED") return ["Reprovado", "warn"];
  if (s === "ARCHIVED" || s === "DELETED") return ["Arquivado", ""];
  return ["Pausado", ""];
}
const RESULT = { "Website contacts": "contatos no site", "Messaging conversations started": "conversas iniciadas", Leads: "cadastros", "Link clicks": "cliques no link" };
const resultName = (t) => RESULT[t] || (t ? t.toLowerCase() : "resultados");
const ctrOf = (a) => (a.impressions ? (a.clicks / a.impressions) * 100 : NaN);
const cpmOf = (a) => (a.impressions ? (a.spend / a.impressions) * 1000 : null);
function stopLive() { for (const f of state.live) f(); state.live = []; }

// ---------- Trilho ----------
async function loadClients() {
  state.clients = await api("/api/clients");
  drawRail();
}
function drawRail() {
  const ul = $("#lista");
  ul.replaceChildren();
  const b = state.busca.toLowerCase();
  const items = state.clients.filter((c) => !b || (c.name || "").toLowerCase().includes(b) || (c.segment || "").toLowerCase().includes(b));
  if (!items.length) { ul.append(el("li", { class: "none" }, state.clients.length ? "Nenhum cliente com esse nome." : "Nenhum cliente cadastrado.")); return; }
  for (const c of items) {
    ul.append(el("li", {}, el("button", { type: "button", "aria-current": state.id === c.id ? "page" : null, onclick: () => go(c.id, "geral") },
      el("span", { class: `orb ${c.status}`, title: STATUS[c.status] || "" }),
      el("span", { class: "nm" }, c.name),
      c.segment ? el("span", { class: "sg" }, c.segment) : null)));
  }
}

// ---------- Navegação ----------
function go(id, tab) { location.hash = id ? `#/c/${id}/${tab || "geral"}` : "#/"; }
async function route() {
  stopLive();
  const m = location.hash.match(/^#\/c\/([0-9a-f-]{36}|novo)\/?(\w+)?/);
  const stage = $("#stage");
  if (!m) {
    state.id = null; state.client = null; drawRail();
    stage.replaceChildren(el("div", { class: "hello" },
      el("h1", {}, "Cada cliente é um sistema."),
      el("p", {}, state.clients.length ? "Escolha um cliente ao lado para ver os anúncios em órbita, os números e os concorrentes." : "Cadastre o primeiro cliente para começar.")));
    return;
  }
  if (m[1] === "novo") { state.id = null; state.client = { status: "ativo" }; drawRail(); drawClient("ficha"); return; }
  const changed = state.id !== m[1];
  state.id = m[1]; state.tab = m[2] || "geral";
  drawRail();
  try {
    if (changed || !state.client || !state.client.id) { state.client = await api(`/api/clients/${state.id}`); state.pick = null; state.camp = ""; state.q = ""; state.filtro = "todos"; }
    drawClient(state.tab);
  } catch (e) { stage.replaceChildren(el("div", { class: "empty" }, el("strong", {}, "Cliente não encontrado"), e.message)); }
}
async function adsOf(plat) {
  const key = `${state.id}:${plat}`;
  if (!state.ads[key]) state.ads[key] = await api(`/api/clients/${state.id}/ads?platform=${plat}`);
  return state.ads[key];
}

// ---------- Cabeçalho do cliente ----------
const TABS = [["geral", "Visão geral"], ["anuncios", "Anúncios"], ["concorrentes", "Concorrentes"], ["ficha", "Ficha"]];
function drawClient(tab) {
  const c = state.client, novo = !c.id;
  const stage = $("#stage");
  const view = el("div", { class: "view" });
  const sub = [c.segment, STATUS[c.status], c.start_date ? `cliente desde ${dataBR(c.start_date)}` : null].filter(Boolean).join(", ");
  stage.replaceChildren(
    el("header", { class: "head" }, el("div", {}, el("h1", {}, novo ? "Novo cliente" : c.name), novo ? null : el("div", { class: "sub" }, sub))),
    novo ? null : el("div", { class: "tabs", role: "tablist" }, TABS.map(([k, t]) => el("button", { role: "tab", type: "button", "aria-selected": String(k === tab), onclick: () => go(c.id, k) }, t))),
    view);
  if (novo || tab === "ficha") return drawFicha(view);
  if (tab === "anuncios") return drawAds(view);
  if (tab === "concorrentes") return drawRivals(view);
  return drawOverview(view);
}

// ---------- Visão geral ----------
async function drawOverview(view) {
  let data;
  try { data = await adsOf("meta"); } catch (e) { view.append(el("div", { class: "empty" }, e.message)); return; }
  const ads = data.anuncios;
  const c = state.client;
  const spend = ads.reduce((s, a) => s + a.spend, 0);
  const withRes = ads.filter((a) => a.results > 0);
  const results = withRes.reduce((s, a) => s + a.results, 0);
  const cpr = results ? withRes.reduce((s, a) => s + a.spend, 0) / results : null;
  const imp = ads.reduce((s, a) => s + a.impressions, 0), clk = ads.reduce((s, a) => s + a.clicks, 0);
  const ativos = ads.filter((a) => a.status === "ACTIVE").length;

  const ceil = c.cost_ceiling;
  const fig = (v, k, big) => el("div", { class: "fig" }, el("div", { class: "v" + (big ? " big" : "") }, v), el("div", { class: "k" }, k));
  const figures = el("div", { class: "figures" },
    fig(brl(spend, 0), "investidos no Meta desde o início da conta", true),
    fig(nf.format(Math.round(results)), "contatos e conversas gerados"),
    fig(cpr === null ? "sem dado" : brl(cpr), ["custo por resultado", ceil && cpr !== null ? [", ", el("em", { class: cpr > ceil ? "over" : "" }, cpr > ceil ? `acima do teto de ${brl(ceil, 0)}` : `dentro do teto de ${brl(ceil, 0)}`)] : null]),
    fig(pct(imp ? (clk / imp) * 100 : NaN), "de quem viu clicou"),
    fig(`${nf.format(ads.length)}`, `anúncios já rodaram, ${nf.format(ativos)} ${ativos === 1 ? "ativo" : "ativos"} agora`));

  const tip = el("div", { class: "tip" });
  const canvas = el("canvas", { role: "img", "aria-label": `Anúncios de ${c.name} em órbita, agrupados por campanha` });
  const orbit = el("div", { class: "orbit" }, canvas, tip,
    el("div", { class: "hint" }, ads.length ? "Cada anel é uma campanha. Cada corpo é um anúncio, e o tamanho mostra quanto ele investiu. Os acesos estão ativos." : ""));
  const ringsUl = el("ul", { class: "rings" });
  const picked = el("div", {});
  const system = el("div", { class: "system" }, orbit, figures, ringsUl, picked);
  view.append(system);

  if (!ads.length) {
    view.append(el("div", { class: "empty" }, el("strong", {}, "Nenhum anúncio sincronizado"), "Os anúncios deste cliente aparecem aqui depois da primeira sincronização com a conta de anúncios."));
  }
  const showPick = (a) => {
    state.pick = a ? a.id : null;
    picked.replaceChildren(a ? pickedPanel(a) : "");
  };
  const o = mountOrbit(canvas, tip, ads, { onPick: showPick, onRing: (i) => [...ringsUl.children].forEach((li, j) => li.classList.toggle("on", j === i)) });
  state.live.push(o.stop);
  o.rings.forEach((r, i) => ringsUl.append(el("li", { onmouseenter: () => o.focusRing(i), onmouseleave: () => o.focusRing(-1) },
    el("i", {}, String(i + 1)), el("span", {}, r.name), el("span", { class: "amt" }, brl(r.spend, 0)))));
  if (state.pick) showPick(ads.find((a) => a.id === state.pick));

  if (data.diario.length > 1) {
    const cv = el("canvas", { role: "img", "aria-label": "Investimento diário no Meta" });
    const stip = el("div", { class: "tip" });
    const total = data.diario.reduce((s, d) => s + d.spend, 0);
    view.append(el("section", { class: "block" }, el("h2", {}, "Ritmo de investimento"),
      el("p", { class: "note" }, `${brl(total, 0)} investidos de ${dataBR(data.diario[0].date)} a ${dataBR(data.diario[data.diario.length - 1].date)}. Passe o cursor para ver cada dia.`),
      el("div", { class: "series" }, cv, stip)));
    state.live.push(mountSeries(cv, stip, data.diario));
  }
  if (data.sincronizado) view.append(el("p", { class: "note", }, `Dados da conta atualizados em ${dataBR(data.sincronizado.at)}.`));
}

function pickedPanel(a) {
  const [st] = adStatus(a.status);
  const acct = state.client.meta_ad_account;
  const dd = (k, v) => el("div", {}, el("dt", {}, k), el("dd", {}, v));
  return el("div", { class: "picked" },
    el("h3", {}, a.name), el("div", { class: "where" }, [a.campaign, st, a.created_time ? `criado em ${dataBR(a.created_time)}` : null].filter(Boolean).join(", ")),
    el("dl", {},
      dd("Investido", brl(a.spend)), dd("Impressões", nf.format(a.impressions)), dd("Cliques", nf.format(a.clicks)), dd("CTR", pct(ctrOf(a))),
      dd("CPM", brl(cpmOf(a))), dd(a.results ? resultName(a.result_type).replace(/^./, (x) => x.toUpperCase()) : "Resultados", a.results ? nf.format(a.results) : "0"), dd("Custo por resultado", a.cost_per_result ? brl(a.cost_per_result) : "sem dado")),
    el("div", { class: "acts" },
      acct ? el("a", { class: "link", target: "_blank", rel: "noopener", href: `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${encodeURIComponent(acct)}&selected_ad_ids=${encodeURIComponent(a.id)}` }, "Abrir no Gerenciador de Anúncios") : null,
      el("button", { class: "link", type: "button", onclick: () => go(state.id, "anuncios") }, "Ver todos os anúncios")));
}

// Sistema orbital: estrela = cliente, anel = campanha, corpo = anúncio.
function mountOrbit(cv, tip, ads, { onPick, onRing }) {
  const ctx = cv.getContext("2d");
  const byCamp = new Map();
  for (const a of ads) { const k = a.campaign || "Sem campanha"; if (!byCamp.has(k)) byCamp.set(k, []); byCamp.get(k).push(a); }
  let groups = [...byCamp.entries()].map(([name, list]) => ({ name, list, spend: list.reduce((s, a) => s + a.spend, 0) })).sort((x, y) => y.spend - x.spend);
  if (groups.length > 7) {
    const rest = groups.slice(6);
    groups = groups.slice(0, 6).concat({ name: `Outras ${rest.length} campanhas`, list: rest.flatMap((g) => g.list), spend: rest.reduce((s, g) => s + g.spend, 0) });
  }
  const maxSpend = Math.max(1, ...ads.map((a) => a.spend));
  const hash = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h / 4294967295; };
  const bodies = [];
  groups.forEach((g, ring) => {
    const list = g.list.slice().sort((x, y) => y.spend - x.spend).slice(0, 46);
    list.forEach((a, i) => bodies.push({ a, ring, th: (i / list.length) * 6.283 + hash(a.id) * 0.5 + ring * 0.9, base: 2.2 + 13 * Math.sqrt(a.spend / maxSpend), size: 0, on: a.status === "ACTIVE" }));
  });
  const n = Math.max(1, groups.length), KY = 0.4, ROT = -0.2;
  let W = 0, H = 0, raf = 0, t0 = performance.now(), last = t0, clock = 0, speed = 1, hover = null, ringFocus = -1, alive = true;
  const fit = () => {
    const r = cv.getBoundingClientRect(), d = Math.min(window.devicePixelRatio || 1, 2);
    W = r.width; H = r.height; cv.width = W * d; cv.height = H * d; ctx.setTransform(d, 0, 0, d, 0, 0);
  };
  const ro = new ResizeObserver(fit); ro.observe(cv); fit();
  const radius = (k, grow) => Math.min(W * 0.48, H * 1.12) * (0.2 + 0.8 * ((k + 1) / n)) * grow;
  const place = (b, grow) => {
    const r = radius(b.ring, grow), th = b.th + clock * (0.06 / (0.45 + b.ring * 0.38));
    const x = r * Math.cos(th), y = r * Math.sin(th) * KY;
    return { x: W / 2 + x * Math.cos(ROT) - y * Math.sin(ROT), y: H / 2 + x * Math.sin(ROT) + y * Math.cos(ROT), z: Math.sin(th) };
  };
  function body(b, p, fade) {
    const s = b.size * (1 + 0.22 * p.z), sel = state.pick === b.a.id, hot = hover === b || sel;
    const dimmed = ringFocus >= 0 && ringFocus !== b.ring;
    ctx.globalAlpha = fade * (dimmed ? 0.18 : 0.55 + 0.45 * (p.z * 0.5 + 0.5));
    if (b.on) {
      ctx.shadowColor = "#fe3904"; ctx.shadowBlur = 18 + s;
      const g = ctx.createRadialGradient(p.x - s * 0.3, p.y - s * 0.3, 0, p.x, p.y, s);
      g.addColorStop(0, "#ffe2d6"); g.addColorStop(0.45, "#fe3904"); g.addColorStop(1, "#8a1d00");
      ctx.fillStyle = g;
    } else {
      ctx.shadowBlur = 0;
      const g = ctx.createRadialGradient(p.x - s * 0.35, p.y - s * 0.35, 0, p.x, p.y, s);
      g.addColorStop(0, "#dfe6f5"); g.addColorStop(1, "#3a4358");
      ctx.fillStyle = g;
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, s, 0, 6.283); ctx.fill();
    ctx.shadowBlur = 0;
    if (hot) { ctx.globalAlpha = fade; ctx.strokeStyle = "#f0ebe8"; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(p.x, p.y, s + 5, 0, 6.283); ctx.stroke(); }
    ctx.globalAlpha = 1;
  }
  function frame(now) {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    speed += ((hover ? 0 : 1) - speed) * 0.08;
    if (!calm) clock += dt * speed;
    const intro = calm ? 1 : Math.max(0, Math.min(1, (now - t0) / 1500)), grow = 1 - Math.pow(1 - intro, 3);
    ctx.clearRect(0, 0, W, H);
    for (let k = 0; k < n; k++) {
      ctx.strokeStyle = `rgba(240,235,232,${ringFocus === k ? 0.5 : 0.12})`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.ellipse(W / 2, H / 2, radius(k, grow), radius(k, grow) * KY, ROT, 0, 6.283); ctx.stroke();
    }
    const k = Math.max(0.55, Math.min(1, W / 720));
    for (const b of bodies) b.size = b.base * k;
    const pts = bodies.map((b) => ({ b, p: place(b, grow) }));
    for (const q of pts) q.b.p = q.p;
    for (const q of pts) if (q.p.z < 0) body(q.b, q.p, intro);
    const pulse = calm ? 1 : 1 + 0.04 * Math.sin(now / 900), R = 26 * k * pulse;
    let g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, R * 5);
    g.addColorStop(0, "rgba(254,57,4,.42)"); g.addColorStop(0.35, "rgba(254,57,4,.10)"); g.addColorStop(1, "rgba(254,57,4,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(W / 2, H / 2, R * 5, 0, 6.283); ctx.fill();
    g = ctx.createRadialGradient(W / 2 - 6, H / 2 - 6, 0, W / 2, H / 2, R);
    g.addColorStop(0, "#fff7f2"); g.addColorStop(0.5, "#ffb294"); g.addColorStop(1, "#fe3904");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(W / 2, H / 2, R, 0, 6.283); ctx.fill();
    for (const q of pts) if (q.p.z >= 0) body(q.b, q.p, intro);
    if (!calm || intro < 1 || frame.dirty) { frame.dirty = false; raf = requestAnimationFrame(frame); }
  }
  const redraw = () => { if (calm) { frame.dirty = true; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame); } };
  const hit = (e) => {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = 1e9;
    for (const b of bodies) { if (!b.p) continue; const d = Math.hypot(b.p.x - x, b.p.y - y) - b.size; if (d < 9 && d < bd) { bd = d; best = b; } }
    return { best, x, y };
  };
  cv.addEventListener("pointermove", (e) => {
    const { best, x, y } = hit(e);
    hover = best; cv.style.cursor = best ? "pointer" : "default";
    if (best) {
      const a = best.a;
      tip.replaceChildren(el("b", {}, a.name), el("span", {}, `${brl(a.spend)} investidos`), el("span", {}, a.results ? `${nf.format(a.results)} ${resultName(a.result_type)} a ${brl(a.cost_per_result)}` : "sem resultado registrado"), el("span", {}, adStatus(a.status)[0]));
      tip.style.transform = `translate(${Math.min(x + 18, W - 290)}px, ${Math.max(8, y - 20)}px)`;
    }
    tip.classList.toggle("on", !!best);
    onRing(best ? best.ring : ringFocus);
    redraw();
  });
  cv.addEventListener("pointerleave", () => { hover = null; tip.classList.remove("on"); onRing(ringFocus); redraw(); });
  cv.addEventListener("click", (e) => { const { best } = hit(e); if (best) { onPick(best.a); redraw(); } });
  raf = requestAnimationFrame(frame);
  return {
    rings: groups,
    focusRing: (i) => { ringFocus = i; redraw(); },
    stop: () => { alive = false; cancelAnimationFrame(raf); ro.disconnect(); },
  };
}

// Série diária de investimento.
function mountSeries(cv, tip, days) {
  const ctx = cv.getContext("2d");
  let W = 0, H = 0, hover = -1;
  const max = Math.max(1, ...days.map((d) => d.spend));
  const padL = 4, padB = 26, padT = 12;
  const X = (i) => padL + (i / (days.length - 1)) * (W - padL * 2);
  const Y = (v) => padT + (1 - v / max) * (H - padT - padB);
  const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  function draw() {
    const r = cv.getBoundingClientRect(), d = Math.min(window.devicePixelRatio || 1, 2);
    W = r.width; H = r.height; cv.width = W * d; cv.height = H * d; ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = "300 12px Poppins, sans-serif"; ctx.fillStyle = "#5d6679"; ctx.textBaseline = "alphabetic";
    days.forEach((dd, i) => {
      if (dd.date.slice(8) === "01") {
        ctx.strokeStyle = "rgba(240,235,232,.10)"; ctx.beginPath(); ctx.moveTo(X(i), padT); ctx.lineTo(X(i), H - padB); ctx.stroke();
        ctx.fillText(MES[+dd.date.slice(5, 7) - 1], X(i) + 4, H - 8);
      }
    });
    ctx.strokeStyle = "rgba(240,235,232,.28)"; ctx.beginPath(); ctx.moveTo(0, H - padB); ctx.lineTo(W, H - padB); ctx.stroke();
    const g = ctx.createLinearGradient(0, padT, 0, H - padB);
    g.addColorStop(0, "rgba(254,57,4,.34)"); g.addColorStop(1, "rgba(254,57,4,0)");
    ctx.beginPath(); ctx.moveTo(X(0), H - padB);
    days.forEach((dd, i) => ctx.lineTo(X(i), Y(dd.spend)));
    ctx.lineTo(X(days.length - 1), H - padB); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); days.forEach((dd, i) => (i ? ctx.lineTo(X(i), Y(dd.spend)) : ctx.moveTo(X(i), Y(dd.spend))));
    ctx.strokeStyle = "#fe3904"; ctx.lineWidth = 1.5; ctx.shadowColor = "#fe3904"; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
    if (hover >= 0) {
      const x = X(hover), y = Y(days[hover].spend);
      ctx.strokeStyle = "rgba(240,235,232,.4)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - padB); ctx.stroke();
      ctx.fillStyle = "#f0ebe8"; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 6.283); ctx.fill();
    }
  }
  const ro = new ResizeObserver(draw); ro.observe(cv);
  cv.addEventListener("pointermove", (e) => {
    const r = cv.getBoundingClientRect();
    hover = Math.max(0, Math.min(days.length - 1, Math.round(((e.clientX - r.left - padL) / (W - padL * 2)) * (days.length - 1))));
    const dd = days[hover];
    tip.replaceChildren(el("b", {}, dataBR(dd.date)), el("span", {}, `${brl(dd.spend)} investidos`), el("span", {}, `${nf.format(dd.impressions)} impressões, ${nf.format(dd.clicks)} cliques`));
    tip.style.transform = `translate(${Math.min(X(hover) + 14, W - 240)}px, 6px)`;
    tip.classList.add("on"); draw();
  });
  cv.addEventListener("pointerleave", () => { hover = -1; tip.classList.remove("on"); draw(); });
  return () => ro.disconnect();
}

// ---------- Anúncios ----------
async function drawAds(view) {
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Plataforma" },
    [["meta", "Meta"], ["google", "Google"]].map(([k, t]) => el("button", { type: "button", "aria-pressed": String(state.plat === k), onclick: () => { state.plat = k; state.camp = ""; drawClient("anuncios"); } }, t)));
  let data;
  try { data = await adsOf(state.plat); } catch (e) { view.append(el("div", { class: "empty" }, e.message)); return; }
  const all = data.anuncios;
  if (!all.length) {
    view.append(el("div", { class: "bar" }, seg), el("div", { class: "empty" },
      el("strong", {}, state.plat === "google" ? "Google Ads ainda não conectado" : "Nenhum anúncio sincronizado"),
      state.plat === "google" ? "Os anúncios do Google aparecem aqui quando a conta deste cliente for conectada à central." : "Os anúncios aparecem aqui depois da primeira sincronização com a conta."));
    return;
  }
  const camps = [...new Set(all.map((a) => a.campaign).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const selCamp = el("select", { "aria-label": "Campanha", onchange: (e) => { state.camp = e.target.value; fill(); } }, el("option", { value: "" }, "Todas as campanhas"), camps.map((c) => el("option", { value: c }, c)));
  selCamp.value = state.camp;
  const filtro = el("div", { class: "seg", role: "group", "aria-label": "Situação" },
    [["todos", "Todos"], ["ativos", "Ativos"], ["parados", "Parados"]].map(([k, t]) => el("button", { type: "button", "aria-pressed": String(state.filtro === k), onclick: (e) => { state.filtro = k; [...filtro.children].forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); fill(); } }, t)));
  const busca = el("input", { type: "search", placeholder: "Buscar anúncio", "aria-label": "Buscar anúncio", oninput: (e) => { state.q = e.target.value; fill(); } });
  busca.value = state.q;
  const count = el("span", { class: "count" });
  const COLS = [["name", "Anúncio", ""], ["status", "Situação", ""], ["spend", "Investido", "num"], ["impressions", "Impressões", "num"], ["ctr", "CTR", "num"], ["cpm", "CPM", "num"], ["results", "Resultados", "num"], ["cost_per_result", "Custo por resultado", "num"], ["created_time", "Criado em", "num"]];
  const thead = el("thead"), tbody = el("tbody");
  const val = (a, k) => (k === "ctr" ? ctrOf(a) : k === "cpm" ? cpmOf(a) : a[k]);
  const maxSpend = Math.max(1, ...all.map((a) => a.spend));
  function fill() {
    const q = state.q.toLowerCase();
    let rows = all.filter((a) => (!state.camp || a.campaign === state.camp) && (state.filtro === "todos" || (state.filtro === "ativos") === (a.status === "ACTIVE")) && (!q || a.name.toLowerCase().includes(q) || (a.campaign || "").toLowerCase().includes(q)));
    const { k, d } = state.sort;
    rows.sort((x, y) => {
      const a = val(x, k), b = val(y, k), na = a === null || a === undefined || Number.isNaN(a), nb = b === null || b === undefined || Number.isNaN(b);
      if (na || nb) return na === nb ? 0 : na ? 1 : -1;
      return (typeof a === "string" ? a.localeCompare(b, "pt-BR") : a - b) * d;
    });
    const total = rows.reduce((s, a) => s + a.spend, 0);
    count.textContent = `${nf.format(rows.length)} ${rows.length === 1 ? "anúncio" : "anúncios"}, ${brl(total, 0)} investidos`;
    thead.replaceChildren(el("tr", {}, COLS.map(([key, t, cls]) => el("th", { class: cls, scope: "col", "aria-sort": k === key ? (d < 0 ? "descending" : "ascending") : null },
      el("button", { type: "button", onclick: () => { state.sort = { k: key, d: k === key ? -d : key === "name" ? 1 : -1 }; fill(); } }, t)))));
    tbody.replaceChildren(...rows.map((a) => {
      const [st, cls] = adStatus(a.status);
      return el("tr", {},
        el("td", {}, el("span", { class: "nm" }, a.name), el("span", { class: "cp", title: a.campaign || "" }, a.campaign || "")),
        el("td", {}, el("span", { class: `st ${cls}` }, st)),
        el("td", { class: "num" }, el("span", { class: "spend" }, brl(a.spend), bar(a.spend / maxSpend))),
        el("td", { class: "num" }, nf.format(a.impressions)),
        el("td", { class: "num" }, pct(ctrOf(a))),
        el("td", { class: "num" }, brl(cpmOf(a))),
        el("td", { class: "num", title: a.results ? resultName(a.result_type) : "" }, a.results ? nf.format(a.results) : "0"),
        el("td", { class: "num" }, a.cost_per_result ? brl(a.cost_per_result) : "sem dado"),
        el("td", { class: "num" }, dataBR(a.created_time)));
    }));
    if (!rows.length) tbody.append(el("tr", {}, el("td", { colspan: String(COLS.length) }, "Nenhum anúncio com esses filtros.")));
  }
  const bar = (f) => { const u = el("u"); u.style.width = `${Math.max(2, Math.round(f * 110))}px`; return u; };
  view.append(el("div", { class: "bar" }, seg, filtro, selCamp, busca, count), el("div", { class: "sheet" }, el("table", {}, thead, tbody)));
  fill();
}

// ---------- Concorrentes ----------
function drawRivals(view) {
  const c = state.client, list = c.concorrentes || [];
  const wrap = el("div", { class: "rivals" });
  const reload = async () => { state.client = await api(`/api/clients/${c.id}`); await loadClients(); drawClient("concorrentes"); };
  const url = (u) => (/^https?:\/\//.test(u) ? u : null);
  const insta = (h) => (h ? `https://www.instagram.com/${encodeURIComponent(h.replace(/^@/, ""))}/` : null);
  function editor(k, row) {
    const f = (name, label, full) => { const i = name === "notes" ? el("textarea", { name }) : el("input", { name }); i.value = k[name] || ""; return el("label", { class: full ? "full" : "" }, label, i); };
    const kind = el("select", { name: "kind" }, el("option", { value: "direto" }, "Concorrente direto"), el("option", { value: "referencia" }, "Referência do nicho"));
    kind.value = k.kind || "direto";
    const form = el("form", { onsubmit: async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form).entries());
      try {
        if (k.id) await api(`/api/competitors/${k.id}`, { method: "PUT", body: JSON.stringify(body) });
        else await api(`/api/clients/${c.id}/competitors`, { method: "POST", body: JSON.stringify(body) });
        toast("Concorrente salvo"); await reload();
      } catch (err) { toast(err.message); }
    } },
      el("div", { class: "grid" }, f("name", "Nome"), el("label", {}, "Tipo", kind), f("website", "Site"), f("instagram", "Instagram"), f("facebook_page", "Link dos anúncios na Biblioteca da Meta", true), f("notes", "O que este concorrente está fazendo", true)),
      el("div", { class: "acts" },
        k.id ? el("button", { class: "link", type: "button", onclick: async () => { try { await api(`/api/competitors/${k.id}`, { method: "DELETE" }); toast("Concorrente removido"); await reload(); } catch (err) { toast(err.message); } } }, "Remover concorrente") : null,
        el("button", { class: "btn", type: "submit" }, "Salvar concorrente")));
    row.append(form);
    form.querySelector("input").focus();
  }
  for (const k of list) {
    const row = el("div", { class: "rival" });
    row.append(...[el("div", { class: "rival-top" },
      el("span", { class: "nm" }, k.name), el("span", { class: "kd" }, k.kind === "referencia" ? "referência do nicho" : "concorrente direto"),
      el("span", { class: "lk" },
        url(k.website) ? el("a", { class: "link", href: k.website, target: "_blank", rel: "noopener" }, "Site") : null,
        insta(k.instagram) ? el("a", { class: "link", href: insta(k.instagram), target: "_blank", rel: "noopener" }, k.instagram) : null,
        url(k.facebook_page) ? el("a", { class: "link", href: k.facebook_page, target: "_blank", rel: "noopener" }, "Anúncios ativos") : null,
        el("button", { class: "link", type: "button", onclick: (e) => { e.currentTarget.hidden = true; editor(k, row); } }, "Editar"))),
      k.notes ? el("p", { class: "nt" }, k.notes) : null].filter(Boolean));
    wrap.append(row);
  }
  const diretos = list.filter((k) => k.kind !== "referencia").length;
  const addRow = el("div", { class: "rival" });
  view.append(el("div", { class: "rivals-head" },
    el("p", {}, list.length ? `${diretos} ${diretos === 1 ? "concorrente direto" : "concorrentes diretos"} e ${list.length - diretos} ${list.length - diretos === 1 ? "referência" : "referências"} do nicho.` : "Nenhum concorrente cadastrado para este cliente."),
    list.length < 15 ? el("button", { class: "btn ghost", type: "button", onclick: (e) => { e.currentTarget.hidden = true; wrap.prepend(addRow); editor({}, addRow); } }, "Adicionar concorrente") : null), wrap);
}

// ---------- Ficha ----------
const SECOES = [
  ["Empresa", [["name", "Nome do cliente"], ["legal_name", "Razão social"], ["cnpj", "CNPJ"], ["segment", "Nicho ou segmento"], ["city", "Cidade"], ["state", "UF", { maxlength: 2 }], ["service_area", "Região de atendimento", { full: true }]]],
  ["Contrato", [["status", "Situação", { select: STATUS }], ["start_date", "Data de entrada", { type: "date" }], ["end_date", "Data de saída", { type: "date" }], ["monthly_fee", "Fee mensal (R$)", { type: "number", step: "0.01" }], ["services", "Serviços contratados", { full: true }]]],
  ["Contato e presença", [["contact_name", "Responsável"], ["contact_phone", "Telefone"], ["contact_email", "E-mail", { type: "email" }], ["website", "Site"], ["instagram", "Instagram"], ["gmb_url", "Google Meu Negócio"]]],
  ["Contas de anúncio", [["meta_ad_account", "Conta de anúncios Meta"], ["google_ads_id", "ID do Google Ads"], ["cost_ceiling", "Teto de custo por resultado (R$)", { type: "number", step: "0.01" }]]],
  ["Negócio", [["avg_ticket", "Ticket médio (R$)", { type: "number", step: "0.01" }], ["audience", "Quem compra", { area: true }], ["pains", "Principais dores do público", { area: true }], ["objections", "Objeções mais comuns", { area: true }], ["differentials", "Diferenciais", { area: true }], ["proofs", "Provas: depoimentos, números, casos, tempo de mercado", { area: true }], ["restrictions", "O que não pode ser dito e regras do setor", { area: true }], ["notes", "Observações internas", { area: true }]]],
];
function drawFicha(view) {
  const c = state.client, novo = !c.id;
  const field = ([k, label, o = {}]) => {
    let i;
    if (o.select) { i = el("select", { name: k }, Object.entries(o.select).map(([v, t]) => el("option", { value: v }, t))); i.value = c[k] || "ativo"; }
    else if (o.area) { i = el("textarea", { name: k }); i.value = c[k] ?? ""; }
    else { i = el("input", { name: k, type: o.type || "text", step: o.step, maxlength: o.maxlength, required: k === "name" }); i.value = c[k] ?? ""; }
    return el("label", { class: o.full || o.area ? "full" : "" }, label, i);
  };
  const form = el("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      if (novo) { const r = await api("/api/clients", { method: "POST", body: JSON.stringify(body) }); toast("Cliente cadastrado"); await loadClients(); go(r.id, "ficha"); }
      else { await api(`/api/clients/${c.id}`, { method: "PUT", body: JSON.stringify(body) }); state.client = await api(`/api/clients/${c.id}`); toast("Ficha salva"); await loadClients(); drawClient("ficha"); }
    } catch (err) { toast(err.message); }
  } },
    SECOES.map(([t, fields]) => el("section", {}, el("h2", {}, t), el("div", { class: "grid" }, fields.map(field)))),
    el("div", { class: "form-acts" }, el("button", { class: "btn", type: "submit" }, novo ? "Cadastrar cliente" : "Salvar ficha")));
  if (!novo) view.append(googleLink(c));
  view.append(form);
}

// Conexão do Google Ads: a chave vem dentro do script e vai direto para a área de transferência
function googleLink(c) {
  const status = el("p", { class: "integ-st" }, "Verificando conexão…");
  const box = el("textarea", { class: "integ-code", readonly: true, hidden: true, spellcheck: "false", "aria-label": "Script do Google Ads" });
  const show = el("button", { class: "btn ghost", type: "button", hidden: true, onclick: () => { box.hidden = !box.hidden; show.textContent = box.hidden ? "Mostrar script" : "Esconder script"; } }, "Mostrar script");
  const gen = el("button", { class: "btn", type: "button", onclick: async () => {
    if (gen.dataset.ok && !gen.dataset.confirm) { gen.dataset.confirm = "1"; gen.textContent = "Gerar nova chave? A antiga para de funcionar"; return; }
    try {
      const r = await api(`/api/clients/${c.id}/integrations/google`, { method: "POST", body: "{}" });
      box.value = r.script; show.hidden = false; delete gen.dataset.confirm; gen.textContent = "Gerar nova chave";
      try { await navigator.clipboard.writeText(r.script); toast("Script copiado. Cole no Google Ads."); }
      catch { box.hidden = false; box.select(); toast("Copie o script selecionado."); }
      status.textContent = "Chave nova gerada. Aguardando o primeiro envio do Google Ads.";
    } catch (e) { toast(e.message); }
  } }, "Gerar e copiar script");
  api(`/api/clients/${c.id}/integrations/google`).then((r) => {
    if (!r.conectado) { status.textContent = "Ainda não conectado."; return; }
    gen.dataset.ok = "1"; gen.textContent = "Gerar nova chave";
    status.textContent = r.last_used ? `Conectado${r.account ? `, conta ${r.account}` : ""}. Último envio em ${dataBR(r.last_used)} às ${r.last_used.slice(11, 16)} (UTC).` : "Chave gerada. Aguardando o primeiro envio do Google Ads.";
  }).catch(() => { status.textContent = "Não foi possível ver a conexão."; });
  return el("section", { class: "integ" },
    el("h2", {}, "Google Ads"),
    el("p", { class: "integ-how" }, "No Google Ads: Ferramentas, Ações em massa, Scripts. Crie um script, cole, autorize e programe para rodar diariamente."),
    status, el("div", { class: "integ-acts" }, gen, show), box);
}

// ---------- Início ----------
document.addEventListener("DOMContentLoaded", async () => {
  try { const me = await api("/api/me"); $("#who").textContent = me.email; }
  catch { $("#stage").replaceChildren(el("div", { class: "empty" }, el("strong", {}, "Sem acesso"), "Sua sessão expirou. Recarregue a página para entrar de novo.")); return; }
  $("#busca").addEventListener("input", (e) => { state.busca = e.target.value; drawRail(); });
  $("#novo").addEventListener("click", () => { location.hash = "#/c/novo"; });
  window.addEventListener("hashchange", route);
  await loadClients();
  route();
});
