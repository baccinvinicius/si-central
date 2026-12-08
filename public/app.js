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
      el("p", {}, state.clients.length ? "Escolha um cliente ao lado para ver os criativos, os números e os concorrentes." : "Cadastre o primeiro cliente para começar.")));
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
const TABS = [["geral", "Visão geral"], ["criativos", "Criativos"], ["concorrentes", "Concorrentes"], ["ficha", "Ficha"]];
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
  if (tab === "criativos" || tab === "anuncios") return drawCreatives(view);
  if (tab === "concorrentes") return drawRivals(view);
  return drawOverview(view);
}

// ---------- Período ----------
const iso = (d) => d.toISOString().slice(0, 10);
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return iso(d); };
const addDays = (s, n) => iso(new Date(Date.parse(s) + n * 86400000));
const PRESETS = [["7", "7 dias"], ["14", "14 dias"], ["30", "30 dias"], ["90", "90 dias"], ["mes", "Este mês"], ["mespassado", "Mês passado"]];
function presetRange(k) {
  const t = today(), y = addDays(t, -1);
  if (k === "mes") return { since: t.slice(0, 8) + "01", until: t };
  if (k === "mespassado") { const first = t.slice(0, 8) + "01"; const end = addDays(first, -1); return { since: end.slice(0, 8) + "01", until: end }; }
  return { since: addDays(y, -(Number(k) - 1)), until: y };
}
state.per = { k: "30", ...presetRange("30") };
function periodBar(onChange) {
  const ini = el("input", { type: "date", value: state.per.since, max: today(), "aria-label": "Início do período" });
  const fim = el("input", { type: "date", value: state.per.until, max: today(), "aria-label": "Fim do período" });
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Período" },
    PRESETS.map(([k, t]) => el("button", { type: "button", "aria-pressed": String(state.per.k === k), onclick: () => { state.per = { k, ...presetRange(k) }; onChange(); } }, t)));
  const custom = () => { if (ini.value && fim.value && ini.value <= fim.value) { state.per = { k: "custom", since: ini.value, until: fim.value }; onChange(); } };
  ini.addEventListener("change", custom); fim.addEventListener("change", custom);
  return el("div", { class: "period" }, seg, el("div", { class: "range" }, ini, el("span", {}, "até"), fim));
}
const qs = (extra = {}) => new URLSearchParams({ since: state.per.since, until: state.per.until, ...extra }).toString();
const delta = (cur, prev, invert) => {
  if (!prev || !Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  const d = ((cur - prev) / prev) * 100;
  const good = invert ? d < 0 : d > 0;
  return el("em", { class: good ? "" : "over" }, `${d > 0 ? "+" : ""}${d.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%`);
};
const PLAT = { meta: "Meta", google: "Google" };
const SIT = { validado: "Validado", em_teste: "Em teste", reprovado: "Reprovado", sem_teto: "Sem teto" };

// ---------- Visão geral ----------
async function drawOverview(view) {
  const body = el("div");
  view.append(periodBar(() => drawClient("geral")), body);
  let d, crs;
  try {
    [d, crs] = await Promise.all([api(`/api/clients/${state.id}/overview?${qs()}`), api(`/api/clients/${state.id}/creatives?${qs({ platform: "meta" })}`).catch(() => null)]);
  } catch (e) { body.append(el("div", { class: "empty" }, el("strong", {}, "Não foi possível carregar"), e.message)); return; }
  const by = (arr) => Object.fromEntries(arr.map((r) => [r.platform, r]));
  const cur = by(d.atual), prev = by(d.anterior);
  const plats = ["meta", "google"].filter((p) => cur[p] || prev[p]);
  if (!plats.length) {
    body.append(el("div", { class: "empty" }, el("strong", {}, "Sem dados no período"), "Conecte as contas de anúncio na Ficha ou escolha outro período."));
    return;
  }
  const all = plats.reduce((a, p) => ({ spend: a.spend + (cur[p]?.spend || 0), conv: a.conv + (cur[p]?.conversions || 0) }), { spend: 0, conv: 0 });
  const allPrev = plats.reduce((a, p) => ({ spend: a.spend + (prev[p]?.spend || 0), conv: a.conv + (prev[p]?.conversions || 0) }), { spend: 0, conv: 0 });
  body.append(el("section", { class: "totals" },
    el("div", { class: "fig" }, el("div", { class: "v big" }, brl(all.spend, 0)), el("div", { class: "k" }, "investidos no período ", delta(all.spend, allPrev.spend))),
    el("div", { class: "fig" }, el("div", { class: "v big" }, nf.format(Math.round(all.conv))), el("div", { class: "k" }, "resultados ", delta(all.conv, allPrev.conv))),
    el("div", { class: "fig" }, el("div", { class: "v big" }, all.conv ? brl(all.spend / all.conv) : "sem dado"), el("div", { class: "k" }, "custo por resultado ", all.conv && allPrev.conv ? delta(all.spend / all.conv, allPrev.spend / allPrev.conv, true) : null))));

  body.append(el("section", { class: "plats" }, plats.map((p) => {
    const c = cur[p] || { spend: 0, impressions: 0, clicks: 0, conversions: 0 }, v = prev[p] || {};
    const cpa = c.conversions ? c.spend / c.conversions : null, vcpa = v.conversions ? v.spend / v.conversions : null;
    const sync = d.sincronizado.find((s) => s.platform === p);
    return el("div", { class: "plat" },
      el("h3", {}, PLAT[p], el("small", {}, sync ? `atualizado em ${dataBR(sync.at)}` : "")),
      el("dl", {},
        el("div", {}, el("dt", {}, "Investimento"), el("dd", {}, brl(c.spend)), el("small", {}, delta(c.spend, v.spend))),
        el("div", {}, el("dt", {}, p === "google" ? "Conversões" : "Resultados"), el("dd", {}, nf.format(Math.round(c.conversions))), el("small", {}, delta(c.conversions, v.conversions))),
        el("div", {}, el("dt", {}, "Custo por resultado"), el("dd", {}, cpa ? brl(cpa) : "sem dado"), el("small", {}, cpa && vcpa ? delta(cpa, vcpa, true) : null)),
        el("div", {}, el("dt", {}, "Taxa de clique"), el("dd", {}, pct(c.impressions ? (c.clicks / c.impressions) * 100 : NaN)))));
  })));

  // Série diária somando as plataformas, com dias sem veiculação
  const map = new Map();
  for (const r of d.serie) { const x = map.get(r.date) || { date: r.date, spend: 0, clicks: 0, conversions: 0 }; x.spend += r.spend; x.clicks += r.clicks; x.conversions += r.conversions; map.set(r.date, x); }
  const days = [];
  for (let s = state.per.since; s <= state.per.until; s = addDays(s, 1)) days.push(map.get(s) || { date: s, spend: 0, clicks: 0, conversions: 0 });
  const cv = el("canvas", { "aria-label": "Investimento por dia" }), stip = el("div", { class: "tip" });
  body.append(el("section", { class: "block" }, el("h2", {}, "Dia a dia"), el("div", { class: "series" }, cv, stip)));
  if (days.length > 1) state.live.push(mountSeries(cv, stip, days));

  if (crs && crs.criativos.length) {
    const top = crs.criativos.filter((x) => x.spend > 0).slice(0, 6);
    if (top.length) body.append(el("section", { class: "block" },
      el("div", { class: "block-head" }, el("h2", {}, "Criativos que mais investiram no Meta"), el("button", { class: "link", type: "button", onclick: () => go(state.id, "criativos") }, "Ver todos os criativos")),
      el("div", { class: "grid-cr small" }, top.map((x) => creativeCard(x, "meta", crs.teto)))));
  }
}

function mountSeries(cv, tip, days) {
  const ctx = cv.getContext("2d");
  let W = 0, H = 0, hover = -1;
  const max = Math.max(1, ...days.map((d) => d.spend));
  const padL = 4, padB = 26, padT = 12, n = Math.max(1, days.length - 1);
  const X = (i) => padL + (i / n) * (W - padL * 2);
  const Y = (v) => padT + (1 - v / max) * (H - padT - padB);
  const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  function draw() {
    const r = cv.getBoundingClientRect(), dp = Math.min(window.devicePixelRatio || 1, 2);
    W = r.width; H = r.height; cv.width = W * dp; cv.height = H * dp; ctx.setTransform(dp, 0, 0, dp, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = "300 12px Poppins, sans-serif"; ctx.fillStyle = "#5d6679";
    const step = days.length > 60 ? 0 : days.length > 20 ? 7 : 1;
    days.forEach((dd, i) => {
      const mark = step === 0 ? dd.date.slice(8) === "01" : i % step === 0;
      if (mark) {
        ctx.strokeStyle = "rgba(240,235,232,.08)"; ctx.beginPath(); ctx.moveTo(X(i), padT); ctx.lineTo(X(i), H - padB); ctx.stroke();
        ctx.fillText(step === 0 ? MES[+dd.date.slice(5, 7) - 1] : dd.date.slice(8) + "/" + dd.date.slice(5, 7), X(i) + 4, H - 8);
      }
    });
    ctx.strokeStyle = "rgba(240,235,232,.28)"; ctx.beginPath(); ctx.moveTo(0, H - padB); ctx.lineTo(W, H - padB); ctx.stroke();
    const g = ctx.createLinearGradient(0, padT, 0, H - padB);
    g.addColorStop(0, "rgba(254,57,4,.34)"); g.addColorStop(1, "rgba(254,57,4,0)");
    ctx.beginPath(); ctx.moveTo(X(0), H - padB); days.forEach((dd, i) => ctx.lineTo(X(i), Y(dd.spend)));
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
    hover = Math.max(0, Math.min(days.length - 1, Math.round(((e.clientX - r.left - padL) / (W - padL * 2)) * n)));
    const dd = days[hover];
    tip.replaceChildren(el("b", {}, dataBR(dd.date)), el("span", {}, `${brl(dd.spend)} investidos`), el("span", {}, `${nf.format(Math.round(dd.conversions || 0))} resultados, ${nf.format(dd.clicks || 0)} cliques`));
    tip.style.transform = `translate(${Math.max(0, Math.min(X(hover) + 14, W - 240))}px, 6px)`;
    tip.classList.add("on"); draw();
  });
  cv.addEventListener("pointerleave", () => { hover = -1; tip.classList.remove("on"); draw(); });
  return () => ro.disconnect();
}

// ---------- Criativos ----------
function thumbOf(x, plat) {
  if (x.has_thumb) return el("img", { src: `/media/${state.id}/${plat}/${encodeURIComponent(x.k)}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.target.replaceWith(textThumb(x)) });
  return textThumb(x);
}
function textThumb(x) { return el("div", { class: "tthumb" }, el("span", {}, (x.name || x.body || "Anúncio").replace(/\{Keyword:([^}]*)\}/g, "$1"))); }
function creativeCard(x, plat, teto) {
  const cpa = x.conversions ? x.spend / x.conversions : null;
  return el("button", { class: `cr ${x.situacao}`, type: "button", onclick: () => openCreative(x, plat) },
    el("div", { class: "thumb" }, thumbOf(x, plat), el("span", { class: `sit ${x.situacao}` }, SIT[x.situacao]), x.active ? el("span", { class: "live", title: "Ativo agora" }) : null),
    el("div", { class: "meta" },
      el("div", { class: "nums" }, el("b", {}, brl(x.spend, 0)), el("span", {}, `${nf.format(Math.round(x.conversions))} res.`), el("span", { class: (x.teto_criativo || teto) && cpa > (x.teto_criativo || teto) ? "over" : "" }, cpa ? brl(cpa) : "sem resultado")),
      el("div", { class: "where" }, x.campaigns.length > 1 ? `${x.campaigns.length} campanhas, ${x.n_ads} anúncios` : (x.campaigns[0] || "Sem campanha"))));
}

async function drawCreatives(view) {
  state.crPlat = state.crPlat || "meta";
  state.crFiltro = state.crFiltro || "todos";
  const holder = el("div");
  const platSeg = el("div", { class: "seg", role: "group", "aria-label": "Plataforma" },
    ["meta", "google"].map((p) => el("button", { type: "button", "aria-pressed": String(state.crPlat === p), onclick: () => { state.crPlat = p; drawClient("criativos"); } }, PLAT[p])));
  view.append(el("div", { class: "bar" }, platSeg), periodBar(() => drawClient("criativos")), holder);
  let r;
  try { r = await api(`/api/clients/${state.id}/creatives?${qs({ platform: state.crPlat })}`); }
  catch (e) { holder.append(el("div", { class: "empty" }, el("strong", {}, "Não foi possível carregar"), e.message)); return; }
  const list = r.criativos;
  if (!list.length) { holder.append(el("div", { class: "empty" }, el("strong", {}, `Nenhum criativo do ${PLAT[state.crPlat]} ainda`), state.crPlat === "meta" ? "Os criativos aparecem quando a conta do Meta estiver conectada à central." : "Os anúncios aparecem depois do primeiro envio do script do Google Ads.")); return; }
  const count = (s) => list.filter((x) => x.situacao === s).length;
  const ativos = list.filter((x) => x.active).length;
  const filtros = [["todos", `Todos ${list.length}`], ["ativos", `Ativos ${ativos}`], ["validado", `Validados ${count("validado")}`], ["em_teste", `Em teste ${count("em_teste")}`], ["reprovado", `Reprovados ${count("reprovado")}`]];
  const grid = el("div", { class: "grid-cr" });
  const fill = () => {
    const f = state.crFiltro;
    const items = list.filter((x) => f === "todos" || (f === "ativos" ? x.active : x.situacao === f));
    grid.replaceChildren(...(items.length ? items.map((x) => creativeCard(x, state.crPlat, r.teto)) : [el("div", { class: "empty" }, "Nenhum criativo neste filtro.")]));
  };
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Situação" }, filtros.map(([k, t]) => el("button", { type: "button", "aria-pressed": String(state.crFiltro === k), onclick: (e) => { state.crFiltro = k; [...seg.children].forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); fill(); } }, t)));
  holder.append(el("div", { class: "bar" }, seg,
    el("span", { class: "count" }, r.teto && !r.teto_estimado ? `Teto por resultado ${brl(r.teto)}` : "Teto por campanha (defina um teto na Ficha para fixar)")),
    el("p", { class: "rule" }, "Validado: pelo menos 14 dias no ar, 3 resultados ou mais e custo dentro do teto. Reprovado: 7 dias ou mais, gastou duas vezes o teto e o custo ficou 30% acima dele. Sem teto na Ficha, a referência de cada criativo é o custo médio das campanhas onde ele rodou, mais 20%."),
    grid);
  fill();
}

async function openCreative(x, plat) {
  const close = () => { layer.remove(); document.removeEventListener("keydown", esc); };
  const esc = (e) => { if (e.key === "Escape") close(); };
  const body = el("div", { class: "drawer-body" }, el("p", { class: "dim" }, "Carregando…"));
  const layer = el("div", { class: "layer", onclick: (e) => { if (e.target === layer) close(); } },
    el("aside", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": "Criativo" },
      el("button", { class: "x", type: "button", onclick: close, "aria-label": "Fechar" }, "Fechar"),
      el("div", { class: "drawer-media" }, thumbOf(x, plat)),
      body));
  document.body.append(layer); document.addEventListener("keydown", esc);
  layer.querySelector(".x").focus();
  let r;
  try { r = await api(`/api/clients/${state.id}/creative?${qs({ platform: plat, k: x.k })}`); }
  catch (e) { body.replaceChildren(el("p", {}, e.message)); return; }
  const lcpa = x.l_conv ? x.l_spend / x.l_conv : null;
  const camps = new Map();
  for (const a of r.anuncios) { const k = a.campaign || "Sem campanha"; if (!camps.has(k)) camps.set(k, new Map()); const sets = camps.get(k); const s = a.adset || "Sem conjunto"; if (!sets.has(s)) sets.set(s, []); sets.get(s).push(a); }
  const cv = el("canvas"), tip = el("div", { class: "tip" });
  body.replaceChildren(
    el("div", { class: "drawer-sit" }, el("span", { class: `sit ${x.situacao}` }, SIT[x.situacao]), x.active ? el("span", { class: "st on" }, "Ativo agora") : el("span", { class: "st" }, "Parado")),
    x.body ? el("p", { class: "copy" }, x.body) : null,
    el("dl", { class: "kv" },
      el("div", {}, el("dt", {}, "No período"), el("dd", {}, brl(x.spend)), el("small", {}, `${nf.format(Math.round(x.conversions))} resultados`)),
      el("div", {}, el("dt", {}, "Desde o início"), el("dd", {}, brl(x.l_spend)), el("small", {}, `${nf.format(Math.round(x.l_conv))} resultados, ${lcpa ? brl(lcpa) + " cada" : "sem resultado"}`)),
      el("div", {}, el("dt", {}, "Dias no ar"), el("dd", {}, nf.format(x.days)), el("small", {}, x.first ? `de ${dataBR(x.first)} a ${dataBR(x.last)}` : "")),
      el("div", {}, el("dt", {}, "Teto do cliente"), el("dd", {}, r.teto ? brl(r.teto) : "sem teto"), el("small", {}, r.teto_estimado ? "estimado pela média da conta" : ""))),
    r.diario.length > 1 ? el("div", { class: "series sm" }, cv, tip) : null,
    el("h3", {}, "Onde ele roda"),
    el("div", { class: "tree" }, [...camps].map(([c, sets]) => el("details", { open: true },
      el("summary", {}, el("span", {}, c)),
      [...sets].map(([s, ads]) => el("details", { open: true, class: "set" },
        el("summary", {}, el("span", {}, s)),
        el("ul", {}, ads.map((a) => { const [t, cls] = adStatus(a.status === "ENABLED" ? "ACTIVE" : a.status); return el("li", {},
          el("span", { class: `st ${cls}` }, a.name),
          el("span", { class: "n" }, `${brl(a.spend, 0)} no período, ${nf.format(Math.round(a.conversions))} res.`)); }))))))));
  if (r.diario.length > 1) {
    const days = []; const m = new Map(r.diario.map((d) => [d.date, d]));
    for (let s = r.diario[0].date; s <= r.diario.at(-1).date; s = addDays(s, 1)) days.push(m.get(s) || { date: s, spend: 0, clicks: 0, conversions: 0 });
    mountSeries(cv, tip, days);
  }
}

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
