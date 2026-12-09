import { syncMeta } from "./meta";
// Central SI Digital: API e entrega do painel.
// Segurança: o acesso passa pelo Cloudflare Access. Este Worker confere o token
// do Access em toda requisição e recusa qualquer uma sem token válido (fecha por padrão).

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN: string; // ex.: sidigital.cloudflareaccess.com
  ACCESS_AUD: string;         // tag AUD da aplicação no Access
  BOOTSTRAP_ADMIN: string;    // e-mail do administrador geral
  META_TOKEN?: string;        // token de usuário do sistema do Meta (só leitura), guardado como segredo
  MEDIA?: R2Bucket;           // miniaturas e vídeos guardados
  AI?: Ai;                    // Workers AI: leitura dos números e roteiros
}

type Role = "admin_geral" | "admin_agencia" | "equipe" | "cliente";
interface User { id: string; agency_id: string; email: string; name: string | null; role: Role; client_id: string | null; active: number }

const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), microphone=(), camera=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  "Cache-Control": "no-store",
};

function withHeaders(res: Response): Response {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  return r;
}

function json(data: unknown, status = 200): Response {
  return withHeaders(new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } }));
}
const fail = (status: number, msg: string) => json({ erro: msg }, status);

// ---------- Verificação do token do Cloudflare Access (RS256) ----------
let jwksCache: { keys: JsonWebKey[]; at: number } | null = null;

function b64urlToBytes(s: string): Uint8Array {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function getKeys(env: Env): Promise<JsonWebKey[]> {
  if (jwksCache && Date.now() - jwksCache.at < 10 * 60 * 1000) return jwksCache.keys;
  const r = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("jwks");
  const body = (await r.json()) as { keys: JsonWebKey[] };
  jwksCache = { keys: body.keys, at: Date.now() };
  return body.keys;
}

async function verifyAccess(req: Request, env: Env): Promise<string | null> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null; // sem configuração, ninguém entra
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (header.alg !== "RS256") return null;
  const keys = await getKeys(env);
  const jwk = keys.find((k: any) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  if (typeof payload.email !== "string") return null;
  return payload.email.toLowerCase();
}

async function loadUser(email: string, env: Env): Promise<User | null> {
  let u = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<User>();
  if (!u && env.BOOTSTRAP_ADMIN && email === env.BOOTSTRAP_ADMIN.toLowerCase()) {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users (id, agency_id, email, name, role) VALUES (?, 'si-digital', ?, 'Administrador', 'admin_geral')").bind(id, email).run();
    u = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<User>();
  }
  if (!u || !u.active) return null;
  await env.DB.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ? AND (last_login IS NULL OR last_login < datetime('now','-10 minutes'))").bind(u.id).run();
  return u;
}

async function audit(env: Env, req: Request, u: User | null, email: string | null, action: string, entity?: string, entityId?: string, detail?: unknown) {
  const cf = (req as any).cf || {};
  await env.DB.prepare("INSERT INTO audit_log (agency_id, user_email, action, entity, entity_id, detail, ip, country) VALUES (?,?,?,?,?,?,?,?)")
    .bind(u?.agency_id ?? null, email, action, entity ?? null, entityId ?? null, detail ? JSON.stringify(detail).slice(0, 4000) : null,
      req.headers.get("CF-Connecting-IP"), cf.country ?? null)
    .run();
}

// ---------- Validação de entrada ----------
const CLIENT_FIELDS: Record<string, number> = {
  name: 160, legal_name: 200, cnpj: 20, segment: 120, city: 120, state: 2, service_area: 300, website: 300, instagram: 120,
  gmb_url: 400, contact_name: 120, contact_phone: 30, contact_email: 160, meta_ad_account: 60, google_ads_id: 30,
  services: 600, audience: 2000, pains: 2000, objections: 2000, differentials: 2000, proofs: 2000, restrictions: 2000,
  notes: 4000, status: 10, start_date: 10, end_date: 10,
};
const NUMERIC_FIELDS = ["monthly_fee", "avg_ticket", "cost_ceiling"];
const COMP_FIELDS: Record<string, number> = { name: 160, kind: 12, website: 300, instagram: 120, facebook_page: 300, domain: 200, notes: 2000 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clean(input: any, fields: Record<string, number>, numeric: string[] = []): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const [k, max] of Object.entries(fields)) {
    if (!(k in input)) continue;
    const v = input[k];
    if (v === null || v === "") { out[k] = null; continue; }
    if (typeof v !== "string") throw new Error(`Campo inválido: ${k}`);
    const s = v.trim();
    if (s.length > max) throw new Error(`Campo muito longo: ${k}`);
    out[k] = s;
  }
  for (const k of numeric) {
    if (!(k in input)) continue;
    const v = input[k];
    if (v === null || v === "") { out[k] = null; continue; }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new Error(`Número inválido: ${k}`);
    out[k] = n;
  }
  for (const d of ["start_date", "end_date"]) if (out[d] && !DATE_RE.test(String(out[d]))) throw new Error(`Data inválida: ${d}`);
  if (out.status && !["ativo", "pausado", "encerrado"].includes(String(out.status))) throw new Error("Situação inválida");
  if (out.kind && !["direto", "referencia"].includes(String(out.kind))) throw new Error("Tipo de concorrente inválido");
  return out;
}

const canWrite = (u: User) => u.role === "admin_geral" || u.role === "admin_agencia" || u.role === "equipe";

// ---------- Rotas ----------
async function api(req: Request, env: Env, u: User, email: string): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "");
  const m = req.method;

  // Proteção contra CSRF: escrita só a partir do próprio painel
  if (m !== "GET") {
    const origin = req.headers.get("Origin");
    if (!origin || origin !== url.origin) return fail(403, "Origem não permitida");
    if (!(req.headers.get("Content-Type") || "").includes("application/json")) return fail(415, "Formato não suportado");
  }

  if (p === "/api/me" && m === "GET") return json({ email: u.email, nome: u.name, papel: u.role });

  // Cliente final só enxerga o próprio cadastro
  const scope = u.role === "cliente" ? " AND id = ?" : "";
  const scopeArgs = u.role === "cliente" ? [u.client_id] : [];

  if (p === "/api/clients" && m === "GET") {
    const status = url.searchParams.get("status");
    const args: unknown[] = [u.agency_id, ...scopeArgs];
    let sql = `SELECT id, name, segment, city, state, status, start_date, end_date, monthly_fee,
      (SELECT COUNT(*) FROM competitors c WHERE c.client_id = clients.id) AS competitors
      FROM clients WHERE agency_id = ?${scope}`;
    if (status && ["ativo", "pausado", "encerrado"].includes(status)) { sql += " AND status = ?"; args.push(status); }
    sql += " ORDER BY status = 'encerrado', name COLLATE NOCASE";
    const r = await env.DB.prepare(sql).bind(...args).all();
    return json(r.results);
  }

  if (p === "/api/clients" && m === "POST") {
    if (!canWrite(u)) return fail(403, "Sem permissão");
    const data = clean(await req.json(), CLIENT_FIELDS, NUMERIC_FIELDS);
    if (!data.name) return fail(400, "Informe o nome do cliente");
    const id = crypto.randomUUID();
    const cols = Object.keys(data);
    await env.DB.prepare(`INSERT INTO clients (id, agency_id, ${cols.join(",")}) VALUES (?, ?, ${cols.map(() => "?").join(",")})`)
      .bind(id, u.agency_id, ...Object.values(data)).run();
    await audit(env, req, u, email, "criar", "cliente", id, { name: data.name });
    return json({ id }, 201);
  }

  let mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})$/);
  if (mm) {
    const id = mm[1];
    const row = await env.DB.prepare(`SELECT * FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(id, u.agency_id, ...scopeArgs).first();
    if (!row) return fail(404, "Cliente não encontrado");
    if (m === "GET") {
      const comps = await env.DB.prepare("SELECT * FROM competitors WHERE client_id = ? AND agency_id = ? ORDER BY kind, name COLLATE NOCASE").bind(id, u.agency_id).all();
      return json({ ...row, concorrentes: comps.results });
    }
    if (m === "PUT") {
      if (!canWrite(u)) return fail(403, "Sem permissão");
      const data = clean(await req.json(), CLIENT_FIELDS, NUMERIC_FIELDS);
      if ("name" in data && !data.name) return fail(400, "Informe o nome do cliente");
      const cols = Object.keys(data);
      if (!cols.length) return json({ ok: true });
      await env.DB.prepare(`UPDATE clients SET ${cols.map((c) => `${c} = ?`).join(",")}, updated_at = datetime('now') WHERE id = ? AND agency_id = ?`)
        .bind(...Object.values(data), id, u.agency_id).run();
      await audit(env, req, u, email, "editar", "cliente", id, { campos: cols });
      return json({ ok: true });
    }
    return fail(405, "Método não permitido");
  }

  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/competitors$/);
  if (mm && m === "POST") {
    if (!canWrite(u)) return fail(403, "Sem permissão");
    const clientId = mm[1];
    const owner = await env.DB.prepare("SELECT id FROM clients WHERE id = ? AND agency_id = ?").bind(clientId, u.agency_id).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM competitors WHERE client_id = ?").bind(clientId).first<{ n: number }>();
    if ((count?.n ?? 0) >= 15) return fail(400, "Limite de 15 concorrentes por cliente");
    const data = clean(await req.json(), COMP_FIELDS);
    if (!data.name) return fail(400, "Informe o nome do concorrente");
    const id = crypto.randomUUID();
    const cols = Object.keys(data);
    await env.DB.prepare(`INSERT INTO competitors (id, agency_id, client_id, ${cols.join(",")}) VALUES (?, ?, ?, ${cols.map(() => "?").join(",")})`)
      .bind(id, u.agency_id, clientId, ...Object.values(data)).run();
    await audit(env, req, u, email, "criar", "concorrente", id, { cliente: clientId, name: data.name });
    return json({ id }, 201);
  }

  mm = p.match(/^\/api\/competitors\/([0-9a-f-]{36})$/);
  if (mm) {
    if (!canWrite(u)) return fail(403, "Sem permissão");
    const id = mm[1];
    const row = await env.DB.prepare("SELECT id, client_id FROM competitors WHERE id = ? AND agency_id = ?").bind(id, u.agency_id).first();
    if (!row) return fail(404, "Concorrente não encontrado");
    if (m === "PUT") {
      const data = clean(await req.json(), COMP_FIELDS);
      if ("name" in data && !data.name) return fail(400, "Informe o nome do concorrente");
      const cols = Object.keys(data);
      if (cols.length) await env.DB.prepare(`UPDATE competitors SET ${cols.map((c) => `${c} = ?`).join(",")} WHERE id = ? AND agency_id = ?`)
        .bind(...Object.values(data), id, u.agency_id).run();
      await audit(env, req, u, email, "editar", "concorrente", id, { campos: cols });
      return json({ ok: true });
    }
    if (m === "DELETE") {
      await env.DB.prepare("DELETE FROM competitors WHERE id = ? AND agency_id = ?").bind(id, u.agency_id).run();
      await audit(env, req, u, email, "remover", "concorrente", id);
      return json({ ok: true });
    }
    return fail(405, "Método não permitido");
  }

  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/ads$/);
  if (mm && m === "GET") {
    const clientId = mm[1];
    const owner = await env.DB.prepare(`SELECT id FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const platform = url.searchParams.get("platform") === "google" ? "google" : "meta";
    const [ads, daily, sync] = await Promise.all([
      env.DB.prepare("SELECT external_id AS id, name, campaign, status, created_time, spend, impressions, clicks, results, result_type, cost_per_result, creative_id FROM ads WHERE client_id = ? AND agency_id = ? AND platform = ? ORDER BY spend DESC").bind(clientId, u.agency_id, platform).all(),
      env.DB.prepare("SELECT date, spend, impressions, clicks FROM ad_daily WHERE client_id = ? AND agency_id = ? AND platform = ? ORDER BY date").bind(clientId, u.agency_id, platform).all(),
      env.DB.prepare("SELECT at, ads_count FROM sync_log WHERE client_id = ? AND agency_id = ? AND platform = ? ORDER BY id DESC LIMIT 1").bind(clientId, u.agency_id, platform).first(),
    ]);
    return json({ plataforma: platform, anuncios: ads.results, diario: daily.results, sincronizado: sync ?? null });
  }

  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/ingest$/);
  if (mm && m === "POST") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    const clientId = mm[1];
    const owner = await env.DB.prepare("SELECT id FROM clients WHERE id = ? AND agency_id = ?").bind(clientId, u.agency_id).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const body = (await req.json()) as any;
    const platform = body?.platform;
    if (platform !== "meta" && platform !== "google") return fail(400, "Plataforma inválida");
    const ads: any[] = Array.isArray(body.ads) ? body.ads : [];
    const daily: any[] = Array.isArray(body.daily) ? body.daily : [];
    if (ads.length > 3000 || daily.length > 1500) return fail(400, "Lote grande demais");
    const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; };
    const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : num(v));
    const stmts: D1PreparedStatement[] = [];
    for (const a of ads) {
      const id = str(String(a?.id ?? ""), 40); const name = str(a?.name, 300);
      if (!id || !name || !/^[0-9A-Za-z_-]+$/.test(id)) return fail(400, "Anúncio inválido no lote");
      stmts.push(env.DB.prepare(`INSERT INTO ads (client_id, agency_id, platform, external_id, name, campaign, status, created_time, spend, impressions, clicks, results, result_type, cost_per_result, creative_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (client_id, platform, external_id) DO UPDATE SET name=excluded.name, campaign=excluded.campaign, status=excluded.status, created_time=excluded.created_time,
          spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, results=excluded.results, result_type=excluded.result_type,
          cost_per_result=excluded.cost_per_result, creative_id=excluded.creative_id, updated_at=datetime('now')
      WHERE ads.name IS NOT excluded.name OR ads.campaign IS NOT excluded.campaign OR ads.status IS NOT excluded.status OR ads.created_time IS NOT excluded.created_time OR ads.spend IS NOT excluded.spend OR ads.impressions IS NOT excluded.impressions OR ads.clicks IS NOT excluded.clicks OR ads.results IS NOT excluded.results OR ads.result_type IS NOT excluded.result_type OR ads.cost_per_result IS NOT excluded.cost_per_result OR ads.creative_id IS NOT excluded.creative_id`)
        .bind(clientId, u.agency_id, platform, id, name, str(a.campaign, 300), str(a.status, 30), str(a.created_time, 30), num(a.spend), Math.round(num(a.impressions)), Math.round(num(a.clicks)),
          numOrNull(a.results), str(a.result_type, 80), numOrNull(a.cost_per_result), str(String(a.creative_id ?? ""), 40)));
    }
    for (const d of daily) {
      const date = str(d?.date, 10);
      if (!date || !DATE_RE.test(date)) return fail(400, "Data inválida no lote");
      stmts.push(env.DB.prepare(`INSERT INTO ad_daily (client_id, agency_id, platform, date, spend, impressions, clicks) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (client_id, platform, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks
      WHERE ad_daily.spend IS NOT excluded.spend OR ad_daily.impressions IS NOT excluded.impressions OR ad_daily.clicks IS NOT excluded.clicks`)
        .bind(clientId, u.agency_id, platform, date, num(d.spend), Math.round(num(d.impressions)), Math.round(num(d.clicks))));
    }
    stmts.push(env.DB.prepare("INSERT INTO sync_log (client_id, agency_id, platform, ads_count) VALUES (?,?,?,?)").bind(clientId, u.agency_id, platform, ads.length));
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    await audit(env, req, u, email, "sincronizar", "anuncios", clientId, { plataforma: platform, anuncios: ads.length, dias: daily.length });
    return json({ ok: true, anuncios: ads.length, dias: daily.length });
  }

  // Visão geral por período: totais por plataforma, período anterior e série diária
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/(overview|creatives|creative)$/);
  if (mm && m === "GET") {
    const clientId = mm[1];
    const cli = await env.DB.prepare(`SELECT id, cost_ceiling FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first<{ id: string; cost_ceiling: number | null }>();
    if (!cli) return fail(404, "Cliente não encontrado");
    const since = url.searchParams.get("since") || "";
    const until = url.searchParams.get("until") || "";
    if (!DATE_RE.test(since) || !DATE_RE.test(until) || since > until) return fail(400, "Período inválido");

    if (mm[2] === "overview") {
      const days = Math.round((Date.parse(until) - Date.parse(since)) / 86400000) + 1;
      const pu = new Date(Date.parse(since) - 86400000).toISOString().slice(0, 10);
      const ps = new Date(Date.parse(since) - days * 86400000).toISOString().slice(0, 10);
      const tot = (a: string, b: string) => env.DB.prepare(`SELECT platform, SUM(spend) spend, SUM(impressions) impressions, SUM(clicks) clicks, SUM(conversions) conversions
        FROM stats_daily WHERE client_id = ? AND level = 'campaign' AND date BETWEEN ? AND ? GROUP BY platform`).bind(clientId, a, b).all();
      const [cur, prev, series, sync] = await Promise.all([
        tot(since, until), tot(ps, pu),
        env.DB.prepare(`SELECT date, platform, SUM(spend) spend, SUM(clicks) clicks, SUM(conversions) conversions FROM stats_daily
          WHERE client_id = ? AND level = 'campaign' AND date BETWEEN ? AND ? GROUP BY date, platform ORDER BY date`).bind(clientId, since, until).all(),
        env.DB.prepare(`SELECT platform, MAX(at) at FROM sync_log WHERE client_id = ? GROUP BY platform`).bind(clientId).all(),
      ]);
      return json({ atual: cur.results, anterior: prev.results, serie: series.results, sincronizado: sync.results, periodo_anterior: { since: ps, until: pu } });
    }

    const platform = url.searchParams.get("platform") === "google" ? "google" : "meta";
    // Teto de custo: o da ficha; sem ele, o custo médio da conta nos dados guardados com folga de 20%
    let ceiling = cli.cost_ceiling, estimado = false;
    if (!ceiling) {
      const avg = await env.DB.prepare("SELECT SUM(spend) / NULLIF(SUM(conversions),0) cpa FROM stats_daily WHERE client_id = ? AND platform = ? AND level = 'campaign'").bind(clientId, platform).first<{ cpa: number | null }>();
      if (avg?.cpa) { ceiling = Math.round(avg.cpa * 1.2 * 100) / 100; estimado = true; }
    }
    // Teto do criativo: o da ficha; sem ele, o custo médio das campanhas onde o criativo rodou, com folga de 20%
    // Validação olha as três coisas juntas: tempo rodando (dias com gasto), quanto já investiu e o resultado.
    // Validado: 10 dias ou mais com gasto, investimento de pelo menos 3 vezes o teto e no mínimo R$ 150 (amostra suficiente),
    //   5 resultados ou mais e custo por resultado dentro do teto.
    // Reprovado: 5 dias ou mais com gasto, investiu 2 vezes o teto e o custo ficou 30% acima dele (ou nenhum resultado).
    // O resto está em teste: pouco tempo, pouco investimento ou poucos resultados para concluir.
    const classify = (L: number, C: number, N: number, ref?: number | null) => {
      const t = cli.cost_ceiling || (ref ? ref * 1.2 : ceiling);
      if (!t) return "sem_teto";
      const cpa = C > 0 ? L / C : null;
      if (N >= 10 && L >= Math.max(3 * t, 150) && C >= 5 && cpa !== null && cpa <= t) return "validado";
      if (N >= 5 && L >= Math.max(2 * t, 50) && (cpa === null || cpa > 1.3 * t)) return "reprovado";
      return "em_teste";
    };
    const statsCte = `WITH s AS (SELECT external_id,
        SUM(CASE WHEN date BETWEEN ?2 AND ?3 THEN spend ELSE 0 END) psp, SUM(CASE WHEN date BETWEEN ?2 AND ?3 THEN impressions ELSE 0 END) pim,
        SUM(CASE WHEN date BETWEEN ?2 AND ?3 THEN clicks ELSE 0 END) pcl, SUM(CASE WHEN date BETWEEN ?2 AND ?3 THEN conversions ELSE 0 END) pcv,
        SUM(spend) lsp, SUM(conversions) lcv,
        CAST(julianday(MAX(CASE WHEN spend > 0 THEN date END)) - julianday(MIN(CASE WHEN spend > 0 THEN date END)) AS INTEGER) + 1 days,
        MIN(CASE WHEN spend > 0 THEN date END) first, MAX(CASE WHEN spend > 0 THEN date END) last
      FROM stats_daily WHERE client_id = ?1 AND platform = ?4 AND level = 'ad' GROUP BY external_id),
      cc AS (SELECT external_id cid, SUM(spend) / NULLIF(SUM(conversions), 0) ccpa FROM stats_daily WHERE client_id = ?1 AND platform = ?4 AND level = 'campaign' GROUP BY external_id)`;

    if (mm[2] === "creatives") {
      const r = await env.DB.prepare(`${statsCte},
      nd AS (SELECT COALESCE(e.creative_key, e.external_id) k, COUNT(DISTINCT d.date) ndays FROM stats_daily d
        JOIN entities e ON e.client_id = d.client_id AND e.platform = d.platform AND e.level = 'ad' AND e.external_id = d.external_id
        WHERE d.client_id = ?1 AND d.platform = ?4 AND d.level = 'ad' AND d.spend > 0 GROUP BY 1)
        SELECT (SELECT ndays FROM nd WHERE nd.k = COALESCE(e.creative_key, e.external_id)) ndays, COALESCE(e.creative_key, e.external_id) k, MAX(e.kind) kind, MAX(e.body) body, MAX(e.name) name, MAX(e.url) url,
          MAX(CASE WHEN e.thumb IS NOT NULL THEN 1 ELSE 0 END) has_thumb, MIN(e.created_time) created,
          COUNT(DISTINCT e.external_id) n_ads, MAX(CASE WHEN e.status IN ('ACTIVE','ENABLED') THEN 1 ELSE 0 END) active,
          json_group_array(DISTINCT c.name) campaigns, COUNT(DISTINCT g.external_id) n_sets,
          SUM(COALESCE(s.psp,0)) spend, SUM(COALESCE(s.pim,0)) impressions, SUM(COALESCE(s.pcl,0)) clicks, SUM(COALESCE(s.pcv,0)) conversions,
          SUM(COALESCE(s.lsp,0)) l_spend, SUM(COALESCE(s.lcv,0)) l_conv, CAST(julianday(MAX(s.last)) - julianday(MIN(s.first)) AS INTEGER) + 1 days, MIN(s.first) first, MAX(s.last) last,
          SUM(COALESCE(s.lsp,0) * cc.ccpa) / NULLIF(SUM(CASE WHEN cc.ccpa IS NOT NULL THEN COALESCE(s.lsp,0) END), 0) ref_cpa
        FROM entities e
        LEFT JOIN s ON s.external_id = e.external_id
        LEFT JOIN entities g ON g.client_id = e.client_id AND g.platform = e.platform AND g.level = 'adset' AND g.external_id = e.parent_id
        LEFT JOIN entities c ON c.client_id = e.client_id AND c.platform = e.platform AND c.level = 'campaign' AND c.external_id = g.parent_id
        LEFT JOIN cc ON cc.cid = c.external_id
        WHERE e.client_id = ?1 AND e.platform = ?4 AND e.level = 'ad'
        GROUP BY k HAVING l_spend > 0 OR active = 1
        ORDER BY spend DESC, l_spend DESC LIMIT 500`).bind(clientId, since, until, platform).all<any>();
      const list = r.results.map((x) => ({ ...x, campaigns: JSON.parse(x.campaigns || "[]").filter(Boolean), ndays: x.ndays || 0, situacao: classify(x.l_spend, x.l_conv, x.ndays || 0, x.ref_cpa), teto_criativo: cli.cost_ceiling || (x.ref_cpa ? Math.round(x.ref_cpa * 120) / 100 : ceiling) }));
      return json({ plataforma: platform, teto: ceiling, teto_estimado: estimado, criativos: list });
    }

    // Detalhe de um criativo: onde ele roda e como foi dia a dia
    const key = url.searchParams.get("k") || "";
    if (!/^[0-9A-Za-z_:-]{1,120}$/.test(key)) return fail(400, "Criativo inválido");
    const [ads, daily] = await Promise.all([
      env.DB.prepare(`${statsCte}
        SELECT e.external_id id, e.name, e.status, e.created_time, g.name adset, c.name campaign, c.status campaign_status,
          COALESCE(s.psp,0) spend, COALESCE(s.pim,0) impressions, COALESCE(s.pcl,0) clicks, COALESCE(s.pcv,0) conversions, COALESCE(s.lsp,0) l_spend, COALESCE(s.lcv,0) l_conv, s.first, s.last
        FROM entities e LEFT JOIN s ON s.external_id = e.external_id
        LEFT JOIN entities g ON g.client_id = e.client_id AND g.platform = e.platform AND g.level = 'adset' AND g.external_id = e.parent_id
        LEFT JOIN entities c ON c.client_id = e.client_id AND c.platform = e.platform AND c.level = 'campaign' AND c.external_id = g.parent_id
        WHERE e.client_id = ?1 AND e.platform = ?4 AND e.level = 'ad' AND COALESCE(e.creative_key, e.external_id) = ?5
        ORDER BY spend DESC, l_spend DESC`).bind(clientId, since, until, platform, key).all(),
      env.DB.prepare(`SELECT d.date, SUM(d.spend) spend, SUM(d.clicks) clicks, SUM(d.conversions) conversions FROM stats_daily d
        JOIN entities e ON e.client_id = d.client_id AND e.platform = d.platform AND e.level = 'ad' AND e.external_id = d.external_id
        WHERE d.client_id = ? AND d.platform = ? AND d.level = 'ad' AND COALESCE(e.creative_key, e.external_id) = ? GROUP BY d.date ORDER BY d.date`).bind(clientId, platform, key).all(),
    ]);
    return json({ anuncios: ads.results, diario: daily.results, teto: ceiling, teto_estimado: estimado });
  }

  // Painel da agência: todos os clientes no período, com o período anterior
  if (p === "/api/overview" && m === "GET") {
    const since = url.searchParams.get("since") || "", until = url.searchParams.get("until") || "";
    if (!DATE_RE.test(since) || !DATE_RE.test(until) || since > until) return fail(400, "Período inválido");
    const days = Math.round((Date.parse(until) - Date.parse(since)) / 86400000) + 1;
    const pu = new Date(Date.parse(since) - 86400000).toISOString().slice(0, 10);
    const ps = new Date(Date.parse(since) - days * 86400000).toISOString().slice(0, 10);
    const q = (a: string, b: string) => env.DB.prepare(`SELECT d.client_id, d.platform, SUM(d.spend) spend, SUM(d.impressions) impressions, SUM(d.clicks) clicks, SUM(d.conversions) conversions
      FROM stats_daily d JOIN clients c ON c.id = d.client_id WHERE c.agency_id = ?${scope.replace("id", "c.id")} AND d.level = 'campaign' AND d.date BETWEEN ? AND ? GROUP BY d.client_id, d.platform`).bind(u.agency_id, ...scopeArgs, a, b).all();
    const [cur, prev, ads, cl] = await Promise.all([q(since, until), q(ps, pu),
      env.DB.prepare(`SELECT e.client_id, e.platform, SUM(CASE WHEN e.status IN ('ACTIVE','ENABLED') THEN 1 ELSE 0 END) ativos, COUNT(*) total FROM entities e JOIN clients c ON c.id = e.client_id WHERE c.agency_id = ? AND e.level = 'ad' GROUP BY e.client_id, e.platform`).bind(u.agency_id).all(),
      env.DB.prepare(`SELECT id, name, segment, status, monthly_fee, start_date, meta_ad_account, google_ads_id FROM clients WHERE agency_id = ?${scope} ORDER BY name COLLATE NOCASE`).bind(u.agency_id, ...scopeArgs).all()]);
    return json({ clientes: cl.results, atual: cur.results, anterior: prev.results, anuncios: ads.results });
  }

  // Estrutura completa da plataforma no período: campanhas, conjuntos ou grupos e anúncios
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/(tree|dims)$/);
  if (mm && m === "GET") {
    const clientId = mm[1];
    const owner = await env.DB.prepare(`SELECT id FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const since = url.searchParams.get("since") || "", until = url.searchParams.get("until") || "";
    if (!DATE_RE.test(since) || !DATE_RE.test(until) || since > until) return fail(400, "Período inválido");
    const platform = url.searchParams.get("platform") === "google" ? "google" : "meta";
    if (mm[2] === "dims") {
      const dim = url.searchParams.get("dim") || "";
      if (!/^[a-z_]{2,20}$/.test(dim)) return fail(400, "Análise inválida");
      const r = await env.DB.prepare(`SELECT key, MAX(label) label, MAX(extra) extra, SUM(spend) spend, SUM(impressions) impressions, SUM(clicks) clicks, SUM(conversions) conversions, MIN(period) first, MAX(period) last
        FROM dims WHERE client_id = ? AND platform = ? AND dim = ? AND period BETWEEN date(?, '-6 days') AND ? GROUP BY key ORDER BY spend DESC, impressions DESC LIMIT 2000`).bind(clientId, platform, dim, since, until).all();
      const avail = await env.DB.prepare("SELECT dim, COUNT(DISTINCT key) n, MAX(period) last FROM dims WHERE client_id = ? AND platform = ? GROUP BY dim").bind(clientId, platform).all();
      return json({ linhas: r.results, disponiveis: avail.results });
    }
    const agg = (level: string) => env.DB.prepare(`SELECT external_id id, SUM(spend) spend, SUM(impressions) impressions, SUM(clicks) clicks, SUM(conversions) conversions,
        COUNT(DISTINCT CASE WHEN spend > 0 THEN date END) dias FROM stats_daily WHERE client_id = ? AND platform = ? AND level = ? AND date BETWEEN ? AND ? GROUP BY external_id`).bind(clientId, platform, level, since, until).all();
    const life = env.DB.prepare(`SELECT external_id id, SUM(spend) spend, SUM(conversions) conversions, MIN(date) first, MAX(date) last FROM stats_daily WHERE client_id = ? AND platform = ? AND level = 'ad' GROUP BY external_id`).bind(clientId, platform).all();
    const ents = env.DB.prepare(`SELECT level, external_id id, parent_id parent, name, status, kind, url, created_time, COALESCE(creative_key, external_id) k, CASE WHEN thumb IS NOT NULL THEN 1 ELSE 0 END has_thumb FROM entities WHERE client_id = ? AND platform = ?`).bind(clientId, platform).all();
    const [ads, camps, lf, en] = await Promise.all([agg("ad"), agg("campaign"), life, ents]);
    return json({ entidades: en.results, anuncios: ads.results, campanhas: camps.results, historico: lf.results });
  }

  // Importação em lote feita pelo administrador (estrutura, miniaturas e métricas por dia)
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/import$/);
  if (mm && m === "POST") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    const owner = await env.DB.prepare("SELECT id FROM clients WHERE id = ? AND agency_id = ?").bind(mm[1], u.agency_id).first();
    if (!owner) return fail(404, "Cliente não encontrado");
    const b = (await req.json()) as any;
    if (b?.platform !== "meta" && b?.platform !== "google") return fail(400, "Plataforma inválida");
    const r = await importBundle(env, mm[1], u.agency_id, b.platform, b);
    await audit(env, req, u, email, "importar", b.platform, mm[1], r);
    return json({ ok: true, ...r });
  }

  // Sincronização manual do Meta (o automático roda todo dia pelo agendamento)
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/sync\/meta$/);
  if (mm && m === "POST") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    const cli = await env.DB.prepare("SELECT id, meta_ad_account FROM clients WHERE id = ? AND agency_id = ?").bind(mm[1], u.agency_id).first<{ id: string; meta_ad_account: string | null }>();
    if (!cli) return fail(404, "Cliente não encontrado");
    if (!cli.meta_ad_account) return fail(400, "Preencha a conta de anúncios Meta na ficha");
    if (!env.META_TOKEN) return fail(400, "Meta ainda não conectado na central");
    const b = (await req.json()) as any;
    if (!DATE_RE.test(b?.since || "") || !DATE_RE.test(b?.until || "") || b.since > b.until) return fail(400, "Período inválido");
    if (Date.parse(b.until) - Date.parse(b.since) > 31 * 86400000) return fail(400, "Período máximo de 31 dias por envio");
    try {
      const r = await syncMeta(env, cli.id, u.agency_id, cli.meta_ad_account, b.since, b.until, !!b.entities);
      await audit(env, req, u, email, "sincronizar", "meta", cli.id, { since: b.since, until: b.until });
      return json({ ok: true, ...r });
    } catch (e: any) { return fail(502, String(e?.message || "Falha no Meta").slice(0, 300)); }
  }

  // Integração do Google Ads: status e geração do script com a chave do cliente
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/integrations\/google$/);
  if (mm) {
    const clientId = mm[1];
    const owner = await env.DB.prepare(`SELECT id, google_ads_id FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first<{ id: string; google_ads_id: string | null }>();
    if (!owner) return fail(404, "Cliente não encontrado");
    if (m === "GET") {
      const row = await env.DB.prepare("SELECT account, created_at, last_used FROM integrations WHERE client_id = ? AND platform = 'google'").bind(clientId).first();
      return json({ conectado: !!row, ...(row || {}) });
    }
    if (m === "POST") {
      if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const secret = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare(`INSERT INTO integrations (client_id, agency_id, platform, secret) VALUES (?, ?, 'google', ?)
        ON CONFLICT (client_id, platform) DO UPDATE SET secret = excluded.secret, created_at = datetime('now'), last_used = NULL`).bind(clientId, u.agency_id, secret).run();
      await audit(env, req, u, email, "gerar_chave", "integracao_google", clientId);
      return json({ script: googleScript(url.origin, clientId, secret) });
    }
    return fail(405, "Método não permitido");
  }

  // Conexões da agência: script único da MCC do Google e situação do Meta
  // Andamento da carga do histórico e orçamento de gravações
  if (p === "/api/agency/historico" && m === "GET") {
    const [bf, wb, er] = await Promise.all([
      env.DB.prepare("SELECT c.name, b.platform, b.oldest, b.inicio, b.done, b.updated_at FROM backfill b JOIN clients c ON c.id = b.client_id WHERE c.agency_id = ? ORDER BY c.name, b.platform").bind(u.agency_id).all(),
      env.DB.prepare("SELECT day, units FROM write_budget ORDER BY day DESC LIMIT 5").all(),
      env.DB.prepare("SELECT c.name, h.msg, h.at FROM hook_errors h JOIN clients c ON c.id = h.client_id WHERE c.agency_id = ? AND h.at >= datetime('now','-2 days') ORDER BY h.at DESC LIMIT 30").bind(u.agency_id).all()]);
    return json({ backfill: bf.results, orcamento: wb.results, erros: er.results });
  }
  if (p === "/api/agency/connections") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    if (m === "GET") {
      const [g, cl, sync] = await Promise.all([
        env.DB.prepare("SELECT created_at, last_used FROM agency_integrations WHERE agency_id = ? AND platform = 'google_mcc'").bind(u.agency_id).first(),
        env.DB.prepare("SELECT id, name, google_ads_id, meta_ad_account, status FROM clients WHERE agency_id = ? ORDER BY name COLLATE NOCASE").bind(u.agency_id).all(),
        env.DB.prepare("SELECT client_id, platform, MAX(at) at FROM sync_log s JOIN clients c ON c.id = s.client_id WHERE c.agency_id = ? GROUP BY client_id, platform").bind(u.agency_id).all(),
      ]);
      const errs = await env.DB.prepare("SELECT e.client_id, e.msg, e.at FROM hook_errors e JOIN clients c ON c.id = e.client_id WHERE c.agency_id = ? AND e.at > datetime('now','-2 days') ORDER BY e.id DESC LIMIT 50").bind(u.agency_id).all();
      return json({ google_mcc: g, meta_token: !!env.META_TOKEN, clientes: cl.results, sincronizado: sync.results, erros: errs.results });
    }
    if (m === "POST") {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const secret = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare(`INSERT INTO agency_integrations (agency_id, platform, secret) VALUES (?, 'google_mcc', ?)
        ON CONFLICT (agency_id, platform) DO UPDATE SET secret = excluded.secret, created_at = datetime('now'), last_used = NULL`).bind(u.agency_id, secret).run();
      await audit(env, req, u, email, "gerar_chave", "integracao_google_mcc", u.agency_id);
      return json({ script: googleMccScript(url.origin, u.agency_id, secret) });
    }
  }

  // Comando por voz: transcreve o áudio gravado na central
  if (p === "/api/voz" && m === "POST") {
    const raw = await req.text();
    if (raw.length > 6_000_000) return fail(413, "Áudio longo demais. Grave até 1 minuto.");
    const b = JSON.parse(raw) as any;
    if (typeof b?.audio !== "string" || !b.audio) return fail(400, "Áudio vazio");
    if (!env.AI) return fail(503, "Transcrição indisponível nesta central");
    try {
      const r: any = await env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio: b.audio, language: "pt" } as any);
      return json({ texto: String(r?.text || "").trim() });
    } catch (e: any) { return fail(502, "Não consegui entender o áudio. Tente de novo."); }
  }

  // Assistente do comando: responde perguntas sobre todas as contas com os números reais
  if (p === "/api/assistente" && m === "POST") {
    const raw = await req.text();
    if (raw.length > 40000) return fail(400, "Conversa longa demais");
    const b = JSON.parse(raw) as any;
    const pergunta = String(b?.texto || "").trim().slice(0, 2000);
    if (!pergunta) return fail(400, "Pergunta vazia");
    const hoje = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
    const d7 = dayAdd(hoje, -6), p7a = dayAdd(hoje, -13), p7b = dayAdd(hoje, -7), d30 = dayAdd(hoje, -29);
    const rows = await env.DB.prepare(`SELECT c.name, c.status, c.segment, c.cost_ceiling, d.platform,
        SUM(CASE WHEN d.date = ?1 THEN d.spend END) h_sp, SUM(CASE WHEN d.date = ?1 THEN d.conversions END) h_cv,
        SUM(CASE WHEN d.date >= ?2 THEN d.spend END) s_sp, SUM(CASE WHEN d.date >= ?2 THEN d.conversions END) s_cv,
        SUM(CASE WHEN d.date BETWEEN ?3 AND ?4 THEN d.spend END) a_sp, SUM(CASE WHEN d.date BETWEEN ?3 AND ?4 THEN d.conversions END) a_cv,
        SUM(d.spend) t_sp, SUM(d.conversions) t_cv
      FROM clients c LEFT JOIN stats_daily d ON d.client_id = c.id AND d.level = 'campaign' AND d.date >= ?5
      WHERE c.agency_id = ?6${scope.replace("id", "c.id").replace("?", "?7")} GROUP BY c.id, d.platform ORDER BY c.name`)
      .bind(hoje, d7, p7a, p7b, d30, u.agency_id, ...scopeArgs).all<any>();
    const f = (v: any) => (v ? Math.round(v * 100) / 100 : 0);
    const linhas = rows.results.map((r) => `${r.name} (${r.status}${r.segment ? ", " + r.segment : ""}${r.cost_ceiling ? ", teto " + r.cost_ceiling : ""}) ${r.platform || "sem dados"}: hoje R$${f(r.h_sp)} e ${f(r.h_cv)} result.; 7 dias R$${f(r.s_sp)} e ${f(r.s_cv)} result.; 7 dias anteriores R$${f(r.a_sp)} e ${f(r.a_cv)} result.; 30 dias R$${f(r.t_sp)} e ${f(r.t_cv)} result.`);
    const hist = (Array.isArray(b?.historico) ? b.historico : []).slice(-6).map((h: any) => `Vinicius: ${String(h?.q || "").slice(0, 600)}\nAssistente: ${String(h?.a || "").slice(0, 900)}`).join("\n");
    try {
      const texto = await pensar(env, ASSIST_SYS, `Hoje é ${hoje}. Números por cliente e plataforma (resultado = lead ou conversão registrada):\n${linhas.join("\n")}\n\n${hist ? "Conversa até agora:\n" + hist + "\n\n" : ""}Pergunta do Vinicius: ${pergunta}`, 700);
      return json({ texto });
    } catch (e: any) { return fail(502, String(e?.message || "O assistente não respondeu").slice(0, 200)); }
  }

  // Leitura dos números por IA: recebe o recorte que está na tela e devolve o diagnóstico
  if (p === "/api/insight" && m === "POST") {
    const raw = await req.text();
    if (raw.length > 60000) return fail(400, "Recorte grande demais para analisar");
    const b = JSON.parse(raw) as any;
    const contexto = String(b?.contexto || "").slice(0, 300);
    let ficha = "";
    if (b?.cliente && /^[0-9a-f-]{36}$/.test(b.cliente)) {
      const c = await env.DB.prepare(`SELECT name, segment, city, state, avg_ticket, cost_ceiling, audience, differentials, services FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(b.cliente, u.agency_id, ...scopeArgs).first<any>();
      if (!c) return fail(404, "Cliente não encontrado");
      ficha = `Cliente: ${c.name}. Nicho: ${c.segment || "não informado"}. Cidade: ${[c.city, c.state].filter(Boolean).join("/") || "não informada"}. Ticket médio: ${c.avg_ticket ?? "não informado"}. Teto de custo por resultado: ${c.cost_ceiling ?? "não definido"}. Público: ${c.audience || "não informado"}. Diferenciais: ${c.differentials || "não informados"}.`;
    }
    try {
      const texto = await pensar(env, INSIGHT_SYS, `${ficha}\nTela analisada: ${contexto}\nPeríodo: ${b?.periodo || "não informado"}\nDados (JSON):\n${JSON.stringify(b?.dados ?? {}).slice(0, 50000)}`, 1100);
      await audit(env, req, u, email, "insight", "ia", b?.cliente || null, { contexto });
      return json({ texto });
    } catch (e: any) { return fail(502, String(e?.message || "A análise não respondeu").slice(0, 200)); }
  }

  // Criativos do mercado: lista, pedidos de relatório, carga e roteiro
  mm = p.match(/^\/api\/clients\/([0-9a-f-]{36})\/market(?:\/(request|import|script))?$/);
  if (mm) {
    const clientId = mm[1], sub = mm[2];
    const cli = await env.DB.prepare(`SELECT id, name, segment, city, state, audience, pains, objections, differentials, proofs, restrictions FROM clients WHERE id = ? AND agency_id = ?${scope}`).bind(clientId, u.agency_id, ...scopeArgs).first<any>();
    if (!cli) return fail(404, "Cliente não encontrado");
    if (!sub && m === "GET") {
      const [ads, jobs] = await Promise.all([
        env.DB.prepare(`SELECT a.*, c.name competitor_name, c.kind competitor_kind FROM market_ads a LEFT JOIN competitors c ON c.id = a.competitor_id WHERE a.client_id = ? ORDER BY a.score DESC LIMIT 400`).bind(clientId).all(),
        env.DB.prepare("SELECT id, competitor_id, status, requested_at, done_at, note FROM market_jobs WHERE client_id = ? ORDER BY id DESC LIMIT 20").bind(clientId).all(),
      ]);
      return json({ anuncios: ads.results, pedidos: jobs.results });
    }
    if (sub === "request" && m === "POST") {
      if (!canWrite(u)) return fail(403, "Sem permissão");
      const b = (await req.json()) as any;
      const comp = b?.competitor_id && /^[0-9a-f-]{36}$/.test(b.competitor_id) ? b.competitor_id : null;
      const open = await env.DB.prepare("SELECT id FROM market_jobs WHERE client_id = ? AND status IN ('pendente','processando') AND COALESCE(competitor_id,'') = COALESCE(?,'')").bind(clientId, comp).first();
      if (open) return json({ ok: true, fila: true });
      await env.DB.prepare("INSERT INTO market_jobs (client_id, agency_id, competitor_id, requested_by) VALUES (?, ?, ?, ?)").bind(clientId, u.agency_id, comp, email).run();
      await audit(env, req, u, email, "pedir_relatorio", "mercado", clientId, { concorrente: comp });
      return json({ ok: true });
    }
    if (sub === "import" && m === "POST") {
      if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
      const b = (await req.json()) as any;
      const ads: any[] = Array.isArray(b?.ads) ? b.ads.slice(0, 600) : [];
      const s = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
      const stmts = ads.filter((a) => a && ID_RE.test(String(a.ad_id || ""))).map((a) => env.DB.prepare(`INSERT INTO market_ads (client_id, agency_id, source, ad_id, competitor_id, page_name, page_id, body, title, link, snapshot_url, media_url, media_type, started, last_seen, days_running, active, platforms, variations, goal, score, hook, analysis)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (client_id, source, ad_id) DO UPDATE SET competitor_id=COALESCE(excluded.competitor_id, market_ads.competitor_id), page_name=excluded.page_name, body=excluded.body, title=excluded.title, link=excluded.link,
          snapshot_url=excluded.snapshot_url, media_url=COALESCE(excluded.media_url, market_ads.media_url), media_type=COALESCE(excluded.media_type, market_ads.media_type), last_seen=excluded.last_seen, days_running=excluded.days_running,
          active=excluded.active, platforms=excluded.platforms, variations=excluded.variations, goal=COALESCE(excluded.goal, market_ads.goal), score=excluded.score, hook=COALESCE(excluded.hook, market_ads.hook), analysis=COALESCE(excluded.analysis, market_ads.analysis), fetched_at=datetime('now')
      WHERE market_ads.competitor_id IS NOT COALESCE(excluded.competitor_id, market_ads.competitor_id) OR market_ads.page_name IS NOT excluded.page_name OR market_ads.body IS NOT excluded.body OR market_ads.title IS NOT excluded.title OR market_ads.link IS NOT excluded.link OR market_ads.snapshot_url IS NOT excluded.snapshot_url OR market_ads.media_url IS NOT COALESCE(excluded.media_url, market_ads.media_url) OR market_ads.media_type IS NOT COALESCE(excluded.media_type, market_ads.media_type) OR market_ads.last_seen IS NOT excluded.last_seen OR market_ads.days_running IS NOT excluded.days_running OR market_ads.active IS NOT excluded.active OR market_ads.platforms IS NOT excluded.platforms OR market_ads.variations IS NOT excluded.variations OR market_ads.goal IS NOT COALESCE(excluded.goal, market_ads.goal) OR market_ads.score IS NOT excluded.score OR market_ads.hook IS NOT COALESCE(excluded.hook, market_ads.hook) OR market_ads.analysis IS NOT COALESCE(excluded.analysis, market_ads.analysis)`)
        .bind(clientId, u.agency_id, a.source === "google" ? "google" : "meta", String(a.ad_id), s(a.competitor_id, 36), s(a.page_name, 200), s(a.page_id, 40), s(a.body, 3000), s(a.title, 300), s(a.link, 500), s(a.snapshot_url, 500), s(a.media_url, 1000), s(a.media_type, 20),
          s(a.started, 10), s(a.last_seen, 10), Math.max(0, Math.round(Number(a.days_running) || 0)), a.active ? 1 : 0, s(a.platforms, 200), Math.max(1, Math.round(Number(a.variations) || 1)), s(a.goal, 40), Number(a.score) || 0, s(a.hook, 500), s(a.analysis, 4000)));
      const jobs: number[] = Array.isArray(b?.jobs) ? b.jobs.filter((x: any) => Number.isInteger(x)) : [];
      for (const j of jobs) stmts.push(env.DB.prepare("UPDATE market_jobs SET status = 'pronto', done_at = datetime('now'), note = ? WHERE id = ? AND client_id = ?").bind(s(b.note, 300), j, clientId));
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      await audit(env, req, u, email, "importar", "mercado", clientId, { anuncios: ads.length });
      return json({ ok: true, anuncios: ads.length });
    }
    if (sub === "script" && m === "POST") {
      const b = (await req.json()) as any;
      const ad = await env.DB.prepare("SELECT page_name, body, title, hook, analysis, media_type, days_running, goal FROM market_ads WHERE client_id = ? AND ad_id = ?").bind(clientId, String(b?.ad_id || "")).first<any>();
      if (!ad) return fail(404, "Criativo não encontrado");
      const ficha = `Cliente: ${cli.name}. Nicho: ${cli.segment || ""}. Cidade: ${[cli.city, cli.state].filter(Boolean).join("/")}. Público: ${cli.audience || ""}. Dores: ${cli.pains || ""}. Objeções: ${cli.objections || ""}. Diferenciais: ${cli.differentials || ""}. Provas: ${cli.proofs || ""}. O que não pode ser dito: ${cli.restrictions || ""}.`;
      const ref = `Anúncio de referência (${ad.page_name}, ${ad.days_running} dias no ar, ${ad.media_type || "formato não informado"}). Texto: ${ad.body || ""} ${ad.title || ""}. Gancho identificado: ${ad.hook || ""}. Engenharia reversa: ${ad.analysis || ""}.`;
      try {
        const texto = await pensar(env, ROTEIRO_SYS, `${ficha}\n${ref}\nPedido extra: ${String(b?.pedido || "").slice(0, 300)}`, 1400);
        await audit(env, req, u, email, "roteiro", "mercado", clientId, { anuncio: b?.ad_id });
        return json({ texto });
      } catch (e: any) { return fail(502, String(e?.message || "O roteiro não saiu").slice(0, 200)); }
    }
    return fail(405, "Método não permitido");
  }

  if (p === "/api/audit" && m === "GET") {
    if (u.role !== "admin_geral" && u.role !== "admin_agencia") return fail(403, "Sem permissão");
    const r = await env.DB.prepare("SELECT user_email, action, entity, entity_id, detail, ip, country, at FROM audit_log WHERE agency_id = ? ORDER BY id DESC LIMIT 200").bind(u.agency_id).all();
    return json(r.results);
  }

  return fail(404, "Rota não encontrada");
}


// ---------- IA (Workers AI) ----------
const MODELO = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const ASSIST_SYS = `Você é o assistente de comando da SI Digital, agência de tráfego pago do Vinicius. Ele fala com você por voz ou texto.
Regras:
- Responda em português do Brasil, curto e direto: no máximo 6 frases ou 6 tópicos. A resposta pode ser lida em voz alta.
- Use só os números fornecidos. Nunca invente número, cliente ou campanha. Se o dado não estiver ali, diga que não tem.
- Na maioria das contas a métrica principal é custo por resultado (lead). Quando houver dado de fechamento, ele vem primeiro.
- Compare com os 7 dias anteriores quando fizer sentido e aponte o que piorou ou melhorou.
- Investimento sem resultado é alerta. Custo 30% acima do período anterior ou do teto também.
- Você não executa nada nas contas. Se ele pedir para executar, descreva em tópicos o que seria feito e lembre que a execução é feita com o Claude no chat principal.
- Nunca recomende Público Advantage+ nem recursos automáticos de IA do Meta.
- Não use travessão. Use ponto ou vírgula.`;
const INSIGHT_SYS = `Você é o gestor de tráfego sênior da SI Digital, agência de performance. Analisa números reais de Meta Ads e Google Ads de um cliente e diz o que fazer.
Regras:
- Português do Brasil, direto, frases curtas, tom de quem decide. Nada de travessão como separador.
- Use só os dados enviados. Não invente número, meta ou benchmark. Se faltar dado para concluir, diga qual dado falta.
- Cite nomes e números exatos dos itens (campanha, conjunto, anúncio, público, palavra) quando apontar algo.
- Considere que resultado é a conversão principal da conta (conversa iniciada, cadastro ou conversão do Google).
- Nunca recomende Público Advantage+ nem ligar recursos de IA do Meta nos anúncios. Públicos e idades são definidos manualmente.
- Não aplique nada: as recomendações são para o gestor executar manualmente.
- Item com investimento zero não consome verba. Ativo com investimento zero é "ativo sem entrega": cite numa linha própria dentro de O que fazer agora, nunca em consumindo verba.
- Compare custo por resultado só entre itens com o mesmo tipo de resultado e com pelo menos 3 resultados; com menos que isso, diga que ainda é cedo.
Formato obrigatório, com estes quatro títulos iniciados por "## ":
## Leitura rápida
(2 a 3 frases com o quadro geral)
## O que está funcionando
- itens
## O que está consumindo verba sem retorno
- itens
## O que fazer agora
- ações concretas, em ordem de impacto, com o número que justifica cada uma`;
const ROTEIRO_SYS = `Você é diretor de criação de performance da SI Digital. Recebe um anúncio validado do mercado (rodando há muitos dias) e a ficha de um cliente, e escreve um roteiro de vídeo novo para o cliente usando a mesma estrutura que fez o anúncio de referência funcionar, sem copiar frases nem marca do concorrente.
Regras: português do Brasil, linguagem simples e falada, nada de frase de efeito vazia, nada de travessão como separador, respeitar o que não pode ser dito. Vídeo vertical de 30 a 45 segundos.
Formato obrigatório com títulos "## ":
## Por que a referência funciona
- gancho, promessa, prova, chamada
## Roteiro
Cena por cena, cada uma com tempo, o que aparece na tela, a fala e o texto na tela.
## Três ganchos alternativos
- três aberturas diferentes para testar
## Legenda do anúncio
texto curto com chamada para ação`;
async function pensar(env: Env, sys: string, user: string, max: number): Promise<string> {
  if (!env.AI) throw new Error("Análise por IA indisponível nesta central");
  const r: any = await env.AI.run(MODELO as any, { messages: [{ role: "system", content: sys }, { role: "user", content: user }], max_tokens: max, temperature: 0.3 } as any);
  const t = String(r?.response || "").trim();
  if (!t) throw new Error("A análise voltou vazia. Tente de novo.");
  return t.replace(/\s+—\s+/g, ". ").replace(/—/g, ",");
}

// ---------- Importação em lote ----------
// entities: { campaign|adset|ad: [[id, parent, name, status, kind, url, thumb, creative_key, body, created], ...] }
// stats: { campaign|ad: [[id, date, spend, impressions, clicks, conversions, value], ...] }
async function importBundle(env: Env, clientId: string, agencyId: string, platform: string, b: any) {
  const stmts: D1PreparedStatement[] = [];
  const ent = `INSERT INTO entities (client_id, agency_id, platform, level, external_id, parent_id, name, status, kind, url, thumb, creative_key, body, created_time)
    SELECT ?, ?, ?, ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'),
      json_extract(value,'$[5]'), json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]'), json_extract(value,'$[9]')
    FROM json_each(?) WHERE json_extract(value,'$[0]') IS NOT NULL
    ON CONFLICT (client_id, platform, level, external_id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, status=excluded.status, kind=COALESCE(excluded.kind, entities.kind),
      url=COALESCE(excluded.url, entities.url), thumb=COALESCE(excluded.thumb, entities.thumb), creative_key=COALESCE(excluded.creative_key, entities.creative_key),
      body=COALESCE(excluded.body, entities.body), created_time=COALESCE(excluded.created_time, entities.created_time), updated_at=datetime('now')
      WHERE entities.parent_id IS NOT excluded.parent_id OR entities.name IS NOT excluded.name OR entities.status IS NOT excluded.status OR entities.kind IS NOT COALESCE(excluded.kind, entities.kind) OR entities.url IS NOT COALESCE(excluded.url, entities.url) OR entities.thumb IS NOT COALESCE(excluded.thumb, entities.thumb) OR entities.creative_key IS NOT COALESCE(excluded.creative_key, entities.creative_key) OR entities.body IS NOT COALESCE(excluded.body, entities.body) OR entities.created_time IS NOT COALESCE(excluded.created_time, entities.created_time)`;
  const st = `INSERT INTO stats_daily (client_id, agency_id, platform, level, external_id, date, spend, impressions, clicks, conversions, conv_value)
    SELECT ?, ?, ?, ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]')
    FROM json_each(?) WHERE json_extract(value,'$[0]') IS NOT NULL
    ON CONFLICT (client_id, platform, level, external_id, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, conversions=excluded.conversions, conv_value=excluded.conv_value
      WHERE stats_daily.spend IS NOT excluded.spend OR stats_daily.impressions IS NOT excluded.impressions OR stats_daily.clicks IS NOT excluded.clicks OR stats_daily.conversions IS NOT excluded.conversions OR stats_daily.conv_value IS NOT excluded.conv_value`;
  let ne = 0, ns = 0;
  // replace: { since, until } apaga as métricas do período antes de gravar (troca carga semanal por dia a dia)
  if (b.replace && DATE_RE.test(String(b.replace.since)) && DATE_RE.test(String(b.replace.until)))
    stmts.push(env.DB.prepare("DELETE FROM stats_daily WHERE client_id = ? AND platform = ? AND level IN ('ad','campaign') AND date BETWEEN ? AND ?").bind(clientId, platform, b.replace.since, b.replace.until));
  for (const level of ["campaign", "adset", "ad"]) {
    const list = b.entities?.[level];
    if (!Array.isArray(list)) continue;
    ne += list.length;
    for (let i = 0; i < list.length; i += 400) stmts.push(env.DB.prepare(ent).bind(clientId, agencyId, platform, level, JSON.stringify(list.slice(i, i + 400))));
  }
  for (const level of ["campaign", "ad"]) {
    const list = b.stats?.[level];
    if (!Array.isArray(list)) continue;
    ns += list.length;
    for (let i = 0; i < list.length; i += 1500) stmts.push(env.DB.prepare(st).bind(clientId, agencyId, platform, level, JSON.stringify(list.slice(i, i + 1500))));
  }
  if (Array.isArray(b.dims)) { stmts.push(...dimStatements(env, clientId, agencyId, platform, b.dims)); ns += b.dims.length; }
  // status: { campaign|adset|ad: [[id, status], ...] } atualiza só a situação de veiculação
  for (const level of ["campaign", "adset", "ad"]) {
    const list = b.status?.[level];
    if (!Array.isArray(list)) continue;
    ne += list.length;
    for (let i = 0; i < list.length; i += 500) stmts.push(env.DB.prepare(`UPDATE entities SET status = (SELECT json_extract(j.value,'$[1]') FROM json_each(?1) j WHERE json_extract(j.value,'$[0]') = entities.external_id), updated_at = datetime('now')
      WHERE client_id = ?2 AND platform = ?3 AND level = ?4 AND external_id IN (SELECT json_extract(value,'$[0]') FROM json_each(?1))`).bind(JSON.stringify(list.slice(i, i + 500)), clientId, platform, level));
  }
  stmts.push(env.DB.prepare("INSERT INTO sync_log (client_id, agency_id, platform, ads_count) VALUES (?, ?, ?, ?)").bind(clientId, agencyId, platform, ns));
  await env.DB.batch(stmts);
  return { entidades: ne, linhas: ns };
}

// rows: [dim, key, label, extra, period(YYYY-MM-DD), spend, impressions, clicks, conversions]
function dimStatements(env: Env, clientId: string, agencyId: string, platform: string, rows: any[]): D1PreparedStatement[] {
  const clean = rows.filter((r) => Array.isArray(r) && /^[a-z_]{2,20}$/.test(String(r[0])) && r[1] != null && DATE_RE.test(String(r[4])))
    .map((r) => [String(r[0]), String(r[1]).slice(0, 300), String(r[2] ?? r[1]).slice(0, 500), r[3] == null ? null : (typeof r[3] === "string" ? r[3] : JSON.stringify(r[3])).slice(0, 1000), String(r[4]),
      Number(r[5]) || 0, Math.round(Number(r[6]) || 0), Math.round(Number(r[7]) || 0), Number(r[8]) || 0]);
  const sql = `INSERT INTO dims (client_id, agency_id, platform, dim, key, label, extra, period, spend, impressions, clicks, conversions)
    SELECT ?, ?, ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'),
      json_extract(value,'$[5]'), json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]') FROM json_each(?) WHERE true
    ON CONFLICT (client_id, platform, dim, key, period) DO UPDATE SET label=excluded.label, extra=excluded.extra, spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, conversions=excluded.conversions
      WHERE dims.label IS NOT excluded.label OR dims.extra IS NOT excluded.extra OR dims.spend IS NOT excluded.spend OR dims.impressions IS NOT excluded.impressions OR dims.clicks IS NOT excluded.clicks OR dims.conversions IS NOT excluded.conversions`;
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < clean.length; i += 1000) out.push(env.DB.prepare(sql).bind(clientId, agencyId, platform, JSON.stringify(clean.slice(i, i + 1000))));
  return out;
}

// ---------- Recebimento do Google Ads (fora do Access, assinado por HMAC) ----------
function hex(buf: ArrayBuffer): string { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""); }
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const ID_RE = /^[0-9A-Za-z_-]{1,60}$/;

async function hookGoogle(req: Request, env: Env, clientId: string, sub?: string): Promise<Response> {
  const deny = () => new Response("negado", { status: 401 });
  if (sub === "/code") {
    if (req.method !== "GET") return deny();
    const integ = await env.DB.prepare("SELECT secret FROM integrations WHERE client_id = ? AND platform = 'google'").bind(clientId).first<{ secret: string }>();
    if (!integ) return deny();
    const ts = req.headers.get("X-SI-Ts") || "";
    if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 900) return deny();
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(integ.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.code`)));
    if (!sameText(expected, (req.headers.get("X-SI-Sig") || "").toLowerCase())) return deny();
    return new Response(`var DIAS = ${await diasGoogle(env, clientId)};\nvar HIST = ${JSON.stringify(await histWindow(env, clientId, "google"))};\n${GOOGLE_CODE}`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (req.method !== "POST") return deny();
  const integ = await env.DB.prepare("SELECT i.secret, i.agency_id FROM integrations i WHERE i.client_id = ? AND i.platform = 'google'").bind(clientId).first<{ secret: string; agency_id: string }>();
  if (!integ) return deny();
  const body = await req.text();
  if (body.length > 1_500_000) return new Response("grande demais", { status: 413 });
  if (!(await signedOk(req, integ.secret, body))) return deny();
  const r = await googleIngest(env, clientId, integ.agency_id, JSON.parse(body));
  if (r) return r;
  await env.DB.prepare("UPDATE integrations SET last_used = datetime('now') WHERE client_id = ? AND platform = 'google'").bind(clientId).run();
  return new Response("ok");
}

async function signedOk(req: Request, secret: string, body: string): Promise<boolean> {
  const ts = req.headers.get("X-SI-Ts") || "";
  const sig = (req.headers.get("X-SI-Sig") || "").toLowerCase();
  if (!/^\d{10}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 900) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${body}`)));
  return sameText(expected, sig);
}

// Quantos dias o script busca: 90 na primeira vez e uma vez por dia; 14 nas execuções de hora em hora
async function diasGoogle(env: Env, clientId: string): Promise<number> {
  const r = await env.DB.prepare("SELECT MAX(at) at, MIN(at) first FROM sync_log WHERE client_id = ? AND platform = 'google'").bind(clientId).first<{ at: string | null }>();
  if (!r?.at) return 90;
  return new Date().getUTCHours() === 6 ? 90 : 14;
}

// Histórico: um pedaço de 30 dias por vez, do mais recente para o mais antigo, sem passar do orçamento diário de gravações
const HIST_UNITS_DIA = 45000;
const dayAdd = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
async function histBudgetOk(env: Env): Promise<boolean> {
  const r = await env.DB.prepare("SELECT units FROM write_budget WHERE day = ?").bind(new Date().toISOString().slice(0, 10)).first<{ units: number }>();
  return (r?.units || 0) < HIST_UNITS_DIA;
}
async function histSpend(env: Env, units: number) {
  await env.DB.prepare("INSERT INTO write_budget (day, units) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET units = units + excluded.units")
    .bind(new Date().toISOString().slice(0, 10), Math.max(1, Math.round(units))).run();
}
async function histWindow(env: Env, clientId: string, platform: string, floor?: string): Promise<{ de: string; ate: string; inicio: string | null } | null> {
  let row = await env.DB.prepare("SELECT oldest, inicio, done FROM backfill WHERE client_id = ? AND platform = ?").bind(clientId, platform).first<{ oldest: string | null; inicio: string | null; done: number }>();
  if (!row) {
    const m = await env.DB.prepare("SELECT MIN(date) d FROM stats_daily WHERE client_id = ? AND platform = ?").bind(clientId, platform).first<{ d: string | null }>();
    const oldest = m?.d || new Date().toISOString().slice(0, 10);
    await env.DB.prepare("INSERT OR IGNORE INTO backfill (client_id, platform, oldest, inicio) VALUES (?, ?, ?, ?)").bind(clientId, platform, oldest, floor || null).run();
    row = { oldest, inicio: floor || null, done: 0 };
  }
  if (row.done || !row.oldest || !(await histBudgetOk(env))) return null;
  const ate = dayAdd(row.oldest, -1);
  let de = dayAdd(ate, -29);
  const lim = row.inicio || floor;
  if (lim && de < lim) de = lim;
  if (lim && ate < lim) { await env.DB.prepare("UPDATE backfill SET done = 1, updated_at = datetime('now') WHERE client_id = ? AND platform = ?").bind(clientId, platform).run(); return null; }
  return { de, ate, inicio: row.inicio };
}
async function histAdvance(env: Env, clientId: string, platform: string, de: string, inicio: string | null | undefined, linhas: number, semDados = false) {
  const done = semDados || (inicio ? de <= inicio : false) ? 1 : 0;
  await env.DB.prepare("UPDATE backfill SET oldest = ?, inicio = COALESCE(?, inicio), done = ?, updated_at = datetime('now') WHERE client_id = ? AND platform = ?")
    .bind(de, inicio || null, done, clientId, platform).run();
  await histSpend(env, linhas * 3 + 10);
}

// Recebimento pela conta de administrador (MCC): uma chave da agência para todas as contas
async function hookGoogleMcc(req: Request, env: Env, agencyId: string, clientId?: string, sub?: string): Promise<Response> {
  const deny = () => new Response("negado", { status: 401 });
  const integ = await env.DB.prepare("SELECT secret FROM agency_integrations WHERE agency_id = ? AND platform = 'google_mcc'").bind(agencyId).first<{ secret: string }>();
  if (!integ) return deny();
  if (sub === "/code" && !clientId) {
    if (req.method !== "GET" || !(await signedOk(req, integ.secret, "code"))) return deny();
    const list = await env.DB.prepare("SELECT id, google_ads_id FROM clients WHERE agency_id = ? AND status = 'ativo' AND google_ads_id IS NOT NULL AND google_ads_id != ''").bind(agencyId).all<{ id: string; google_ads_id: string }>();
    const contas: { id: string; cid: string; dias: number; hist: unknown }[] = [];
    for (const c of list.results) contas.push({ id: c.id, cid: c.google_ads_id.replace(/\D/g, "").replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3"), dias: await diasGoogle(env, c.id), hist: await histWindow(env, c.id, "google") });
    await env.DB.prepare("UPDATE agency_integrations SET last_used = datetime('now') WHERE agency_id = ? AND platform = 'google_mcc'").bind(agencyId).run();
    return new Response(`var CONTAS = ${JSON.stringify(contas)};\nvar DIAS = 90;\nvar HIST = null;\n${GOOGLE_CODE}`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (req.method !== "POST" || !clientId) return deny();
  const owner = await env.DB.prepare("SELECT id FROM clients WHERE id = ? AND agency_id = ?").bind(clientId, agencyId).first();
  if (!owner) return deny();
  const body = await req.text();
  if (body.length > 1_500_000) return new Response("grande demais", { status: 413 });
  if (!(await signedOk(req, integ.secret, body))) return deny();
  const r = await googleIngest(env, clientId, agencyId, JSON.parse(body));
  return r || new Response("ok");
}

async function googleIngest(env: Env, clientId: string, ag: string, data: any): Promise<Response | null> {
  const s = (v: unknown, max: number) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
  const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? x : 0; };
  const stmts: D1PreparedStatement[] = [];
  const upsertEnt = `INSERT INTO entities (client_id, agency_id, platform, level, external_id, parent_id, name, status, kind, url)
    SELECT ?, ?, 'google', ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]')
    FROM json_each(?) WHERE true
    ON CONFLICT (client_id, platform, level, external_id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, status=excluded.status, kind=excluded.kind, url=excluded.url, updated_at=datetime('now')
      WHERE entities.parent_id IS NOT excluded.parent_id OR entities.name IS NOT excluded.name OR entities.status IS NOT excluded.status OR entities.kind IS NOT excluded.kind OR entities.url IS NOT excluded.url`;

  if (data.kind === "entities") {
    if (data.account && /^[0-9-]{6,20}$/.test(String(data.account)))
      stmts.push(env.DB.prepare("UPDATE integrations SET account = ? WHERE client_id = ? AND platform = 'google'").bind(String(data.account), clientId));
    for (const [level, list] of [["campaign", data.campaigns], ["adset", data.adgroups], ["ad", data.ads]] as const) {
      if (!Array.isArray(list)) continue;
      if (list.length > 20000) return new Response("lote inválido", { status: 400 });
      const rows: unknown[] = [];
      for (const r of list) {
        if (!Array.isArray(r) || !ID_RE.test(String(r[0]))) return new Response("lote inválido", { status: 400 });
        rows.push([String(r[0]), r[1] == null ? null : String(r[1]).slice(0, 60), s(r[2], 300) || "Sem nome", s(r[3], 30), s(r[4], 60), s(r[5], 500)]);
      }
      for (let i = 0; i < rows.length; i += 800) stmts.push(env.DB.prepare(upsertEnt).bind(clientId, ag, level, JSON.stringify(rows.slice(i, i + 800))));
    }
  } else if (data.kind === "stats") {
    const level = data.level;
    if (level !== "campaign" && level !== "ad" && level !== "adset") return new Response("nível inválido", { status: 400 });
    const list = Array.isArray(data.rows) ? data.rows : [];
    if (list.length > 6000) return new Response("lote grande demais", { status: 400 });
    const rows: unknown[] = [];
    for (const r of list) {
      if (!Array.isArray(r) || !ID_RE.test(String(r[0])) || !DATE_RE.test(String(r[1]))) return new Response("lote inválido", { status: 400 });
      rows.push([String(r[0]), String(r[1]), n(r[2]), Math.round(n(r[3])), Math.round(n(r[4])), n(r[5]), n(r[6])]);
    }
    const sql = `INSERT INTO stats_daily (client_id, agency_id, platform, level, external_id, date, spend, impressions, clicks, conversions, conv_value)
      SELECT ?, ?, 'google', ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]')
      FROM json_each(?) WHERE true
      ON CONFLICT (client_id, platform, level, external_id, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, conversions=excluded.conversions, conv_value=excluded.conv_value
      WHERE stats_daily.spend IS NOT excluded.spend OR stats_daily.impressions IS NOT excluded.impressions OR stats_daily.clicks IS NOT excluded.clicks OR stats_daily.conversions IS NOT excluded.conversions OR stats_daily.conv_value IS NOT excluded.conv_value`;
    for (let i = 0; i < rows.length; i += 1500) stmts.push(env.DB.prepare(sql).bind(clientId, ag, level, JSON.stringify(rows.slice(i, i + 1500))));
  } else if (data.kind === "dims") {
    const list = Array.isArray(data.rows) ? data.rows : [];
    if (list.length > 6000) return new Response("lote grande demais", { status: 400 });
    stmts.push(...dimStatements(env, clientId, ag, "google", list));
  } else if (data.kind === "hist") {
    if (!DATE_RE.test(String(data.de)) || (data.inicio != null && !DATE_RE.test(String(data.inicio)))) return new Response("lote inválido", { status: 400 });
    await histAdvance(env, clientId, "google", String(data.de), data.inicio == null ? null : String(data.inicio), Number(data.linhas) || 0, !!data.semDados);
  } else if (data.kind === "erro") {
    console.error("script google", clientId, String(data.msg || "").slice(0, 500));
    stmts.push(env.DB.prepare("INSERT INTO hook_errors (client_id, platform, msg) VALUES (?, 'google', ?)").bind(clientId, String(data.msg || "").slice(0, 1000)));
  } else if (data.kind === "done") {
    // Série diária da conta e resumo por anúncio, usados pela visão atual
    stmts.push(env.DB.prepare(`INSERT INTO ad_daily (client_id, agency_id, platform, date, spend, impressions, clicks)
      SELECT client_id, agency_id, 'google', date, SUM(spend), SUM(impressions), SUM(clicks) FROM stats_daily
      WHERE client_id = ? AND platform = 'google' AND level = 'campaign' GROUP BY date
      ON CONFLICT (client_id, platform, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks
      WHERE ad_daily.spend IS NOT excluded.spend OR ad_daily.impressions IS NOT excluded.impressions OR ad_daily.clicks IS NOT excluded.clicks`).bind(clientId));
    stmts.push(env.DB.prepare(`INSERT INTO ads (client_id, agency_id, platform, external_id, name, campaign, status, spend, impressions, clicks, results, result_type, cost_per_result)
      SELECT e.client_id, e.agency_id, 'google', e.external_id, e.name, c.name, e.status, COALESCE(t.sp,0), COALESCE(t.im,0), COALESCE(t.cl,0), t.cv, 'Conversões',
        CASE WHEN t.cv > 0 THEN t.sp / t.cv END
      FROM entities e
      LEFT JOIN entities g ON g.client_id = e.client_id AND g.platform = 'google' AND g.level = 'adset' AND g.external_id = e.parent_id
      LEFT JOIN entities c ON c.client_id = e.client_id AND c.platform = 'google' AND c.level = 'campaign' AND c.external_id = g.parent_id
      LEFT JOIN (SELECT external_id, SUM(spend) sp, SUM(impressions) im, SUM(clicks) cl, SUM(conversions) cv FROM stats_daily WHERE client_id = ? AND platform = 'google' AND level = 'ad' GROUP BY external_id) t ON t.external_id = e.external_id
      WHERE e.client_id = ? AND e.platform = 'google' AND e.level = 'ad' AND true
      ON CONFLICT (client_id, platform, external_id) DO UPDATE SET name=excluded.name, campaign=excluded.campaign, status=excluded.status, spend=excluded.spend,
        impressions=excluded.impressions, clicks=excluded.clicks, results=excluded.results, result_type=excluded.result_type, cost_per_result=excluded.cost_per_result, updated_at=datetime('now')
      WHERE ads.name IS NOT excluded.name OR ads.campaign IS NOT excluded.campaign OR ads.status IS NOT excluded.status OR ads.spend IS NOT excluded.spend OR ads.impressions IS NOT excluded.impressions OR ads.clicks IS NOT excluded.clicks OR ads.results IS NOT excluded.results OR ads.result_type IS NOT excluded.result_type OR ads.cost_per_result IS NOT excluded.cost_per_result`).bind(clientId, clientId));
    stmts.push(env.DB.prepare("INSERT INTO sync_log (client_id, agency_id, platform, ads_count) SELECT ?, ?, 'google', COUNT(*) FROM entities WHERE client_id = ? AND platform = 'google' AND level = 'ad'").bind(clientId, ag, clientId));
  } else return new Response("tipo inválido", { status: 400 });
  if (stmts.length) await env.DB.batch(stmts);
  return null;
}

function googleScript(origin: string, clientId: string, secret: string): string {
  return `// Central SI Digital: envia os dados desta conta do Google Ads para a central.
// Programe para rodar diariamente. Não compartilhe este script: ele contém a chave do cliente.
// O código de coleta vem da central a cada execução, então melhorias chegam sem colar de novo.
var CENTRAL = '${origin}/hook/google/${clientId}';
var CHAVE = '${secret}';

function main() {
  var ts = String(Math.floor(Date.now() / 1000));
  var r = UrlFetchApp.fetch(CENTRAL + '/code', { method: 'get', headers: { 'X-SI-Ts': ts, 'X-SI-Sig': assinar(ts + '.code') }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('A central recusou o acesso (' + r.getResponseCode() + ')');
  (0, eval)(r.getContentText());
  executar();
}

function assinar(texto) {
  var bytes = Utilities.computeHmacSha256Signature(texto, CHAVE, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var h = (b & 255).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
}
`;
}

function googleMccScript(origin: string, agencyId: string, secret: string): string {
  return `// Central SI Digital: envia TODAS as contas de clientes desta MCC para a central.
// Cole na conta de administrador (MCC), em Ferramentas, Ações em massa, Scripts. Programe para rodar a cada hora.
// Não compartilhe este script: ele contém a chave da agência. As contas vêm da Ficha de cada cliente (ID do Google Ads).
var BASE = '${origin}/hook/gmcc/${agencyId}';
var CENTRAL = BASE;
var CHAVE = '${secret}';

function main() {
  var ts = String(Math.floor(Date.now() / 1000));
  var r = UrlFetchApp.fetch(BASE + '/code', { method: 'get', headers: { 'X-SI-Ts': ts, 'X-SI-Sig': assinar(ts + '.code') }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('A central recusou o acesso (' + r.getResponseCode() + ')');
  (0, eval)(r.getContentText());
  executarTodas();
}

function assinar(texto) {
  var bytes = Utilities.computeHmacSha256Signature(texto, CHAVE, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var h = (b & 255).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
}
`;
}

// Código de coleta servido ao script do Google Ads (roda dentro do Google Ads, só leitura)
const GOOGLE_CODE = String.raw`
function executarTodas() {
  var falhas = [];
  for (var i = 0; i < CONTAS.length; i++) {
    var c = CONTAS[i];
    var it = AdsManagerApp.accounts().withIds([c.cid]).get();
    if (!it.hasNext()) { falhas.push(c.cid + ' (não está nesta MCC)'); continue; }
    AdsManagerApp.select(it.next());
    CENTRAL = BASE + '/' + c.id; DIAS = c.dias; HIST = c.hist || null;
    try { executar(); } catch (e) { falhas.push(c.cid + ': ' + e); }
  }
  if (falhas.length) Logger.log('Contas com problema: ' + falhas.join('; '));
}
function executar() {
  var conta = AdsApp.currentAccount();
  var tz = conta.getTimeZone();
  var hoje = new Date();
  coletar(conta, tz, Utilities.formatDate(new Date(hoje.getTime() - DIAS * 86400000), tz, 'yyyy-MM-dd'), Utilities.formatDate(hoje, tz, 'yyyy-MM-dd'), true);
  if (HIST) {
    try {
      var inicio = HIST.inicio;
      if (!inicio) {
        var q0 = AdsApp.search("SELECT segments.date FROM customer WHERE segments.date BETWEEN '2005-01-01' AND '" + HIST.ate + "' AND metrics.impressions > 0 ORDER BY segments.date ASC LIMIT 1");
        if (!q0.hasNext()) { enviar({ kind: 'hist', de: HIST.de, inicio: null, linhas: 0, semDados: true }); HIST = null; }
        else { inicio = q0.next().segments.date; if (HIST.de < inicio) HIST.de = inicio; }
      }
      if (HIST) {
        var linhas = HIST.de <= HIST.ate ? coletar(conta, tz, HIST.de, HIST.ate, false) : 0;
        enviar({ kind: 'hist', de: HIST.de, inicio: inicio, linhas: linhas });
        Logger.log('Histórico: ' + HIST.de + ' a ' + HIST.ate + ' (' + linhas + ' linhas)');
      }
    } catch (e) { enviar({ kind: 'erro', msg: 'historico: ' + e }); }
  }
  enviar({ kind: 'done' });
}
function coletar(conta, tz, de, ate, entidades) {
  var periodo = " segments.date BETWEEN '" + de + "' AND '" + ate + "'";
  var campanhas = {}, grupos = {}, anuncios = {}, rc = [], ra = [];
  var n = function (v) { return Number(v || 0); };
  var met = function (m) { return [n(m.costMicros) / 1e6, n(m.impressions), n(m.clicks), n(m.conversions)]; };

  var it = AdsApp.search("SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE" + periodo + " AND metrics.impressions > 0");
  while (it.hasNext()) { var r = it.next(); campanhas[r.campaign.id] = [String(r.campaign.id), null, r.campaign.name, r.campaign.status, r.campaign.advertisingChannelType, null];
    rc.push([String(r.campaign.id), r.segments.date].concat(met(r.metrics)).concat([n(r.metrics.conversionsValue)])); }
  it = AdsApp.search("SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type FROM campaign WHERE campaign.status != 'REMOVED'");
  while (it.hasNext()) { var c = it.next(); campanhas[c.campaign.id] = [String(c.campaign.id), null, c.campaign.name, c.campaign.status, c.campaign.advertisingChannelType, null]; }
  it = AdsApp.search("SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id FROM ad_group WHERE campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED'");
  while (it.hasNext()) { var g = it.next(); grupos[g.adGroup.id] = [String(g.adGroup.id), String(g.campaign.id), g.adGroup.name, g.adGroup.status, null, null]; }
  it = AdsApp.search("SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM ad_group_ad WHERE" + periodo + " AND metrics.impressions > 0");
  while (it.hasNext()) { var a = it.next(); var id = a.adGroup.id + '_' + a.adGroupAd.ad.id;
    if (!grupos[a.adGroup.id]) grupos[a.adGroup.id] = [String(a.adGroup.id), String(a.campaign.id), a.adGroup.name, a.adGroup.status, null, null];
    anuncios[id] = linhaAnuncio(id, a); ra.push([id, a.segments.date].concat(met(a.metrics)).concat([n(a.metrics.conversionsValue)])); }
  it = AdsApp.search("SELECT ad_group.id, campaign.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.status, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines FROM ad_group_ad WHERE campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND ad_group_ad.status != 'REMOVED'");
  while (it.hasNext()) { var b = it.next(); var bid = b.adGroup.id + '_' + b.adGroupAd.ad.id; anuncios[bid] = linhaAnuncio(bid, b); }

  if (entidades) enviar({ kind: 'entities', account: conta.getCustomerId(), campaigns: valores(campanhas), adgroups: valores(grupos), ads: valores(anuncios) });
  for (var i = 0; i < rc.length; i += 4000) enviar({ kind: 'stats', level: 'campaign', rows: rc.slice(i, i + 4000) });
  for (var j = 0; j < ra.length; j += 4000) enviar({ kind: 'stats', level: 'ad', rows: ra.slice(j, j + 4000) });

  var segunda = function (d) { var x = new Date(d.getTime()); var w = (x.getDay() + 6) % 7; x.setDate(x.getDate() - w); return Utilities.formatDate(x, tz, 'yyyy-MM-dd'); };
  var semana = " segments.week >= '" + segunda(new Date(de + 'T12:00:00Z')) + "' AND segments.week <= '" + segunda(new Date(ate + 'T12:00:00Z')) + "'";
  var dims = [];
  var coleta = function (nome, consulta, linha) {
    try { var q = AdsApp.search(consulta); while (q.hasNext()) { var x = linha(q.next()); if (x) dims.push(x); } }
    catch (e) { enviar({ kind: 'erro', msg: nome + ': ' + e }); }
  };
  coleta('palavras', "SELECT campaign.id, ad_group.id, ad_group.name, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.quality_info.quality_score, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM keyword_view WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { var k = r.adGroupCriterion; return ['keyword', r.adGroup.id + '~' + k.criterionId, k.keyword.text, { m: k.keyword.matchType, s: k.status, q: k.qualityInfo ? k.qualityInfo.qualityScore : null, g: r.adGroup.name, c: String(r.campaign.id) }, r.segments.week].concat(met(r.metrics)); });
  coleta('termos', "SELECT campaign.id, ad_group.name, search_term_view.search_term, search_term_view.status, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM search_term_view WHERE" + semana + " AND metrics.clicks > 0",
    function (r) { return ['search_term', r.searchTermView.searchTerm + '|' + r.campaign.id, r.searchTermView.searchTerm, { s: r.searchTermView.status, g: r.adGroup.name, c: String(r.campaign.id) }, r.segments.week].concat(met(r.metrics)); });
  coleta('titulos', "SELECT asset.id, asset.text_asset.text, ad_group_ad_asset_view.field_type, ad_group_ad_asset_view.performance_label, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group_ad_asset_view WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { if (!r.asset.textAsset) return null; return ['asset', String(r.asset.id) + '|' + r.adGroupAdAssetView.fieldType, r.asset.textAsset.text, { t: r.adGroupAdAssetView.fieldType, p: r.adGroupAdAssetView.performanceLabel }, r.segments.week].concat(met(r.metrics)); });
  coleta('idade', "SELECT ad_group_criterion.age_range.type, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM age_range_view WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { var t = r.adGroupCriterion.ageRange.type; return ['age', t, t].concat([null, r.segments.week]).concat(met(r.metrics)); });
  coleta('genero', "SELECT ad_group_criterion.gender.type, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM gender_view WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { var t = r.adGroupCriterion.gender.type; return ['gender', t, t, null, r.segments.week].concat(met(r.metrics)); });
  coleta('dispositivo', "SELECT segments.device, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { return ['device', r.segments.device, r.segments.device, null, r.segments.week].concat(met(r.metrics)); });
  coleta('horario', "SELECT segments.hour, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { return ['hour', String(r.segments.hour), String(r.segments.hour), null, r.segments.week].concat(met(r.metrics)); });
  var cidades = {};
  coleta('regiao', "SELECT segments.geo_target_city, segments.week, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM geographic_view WHERE" + semana + " AND metrics.impressions > 0",
    function (r) { var g = r.segments.geoTargetCity; if (!g) return null; var gid = g.split('/').pop(); cidades[gid] = 1; return ['region', gid, gid, null, r.segments.week].concat(met(r.metrics)); });
  try {
    var ids = Object.keys(cidades);
    for (var p = 0; p < ids.length; p += 200) {
      var q = AdsApp.search("SELECT geo_target_constant.id, geo_target_constant.canonical_name FROM geo_target_constant WHERE geo_target_constant.id IN (" + ids.slice(p, p + 200).join(',') + ")");
      while (q.hasNext()) { var gt = q.next().geoTargetConstant; cidades[String(gt.id)] = gt.canonicalName; }
    }
    dims.forEach(function (d) { if (d[0] === 'region' && cidades[d[1]] && cidades[d[1]] !== 1) d[2] = cidades[d[1]]; });
  } catch (e) { enviar({ kind: 'erro', msg: 'nomes de regiao: ' + e }); }
  for (var k = 0; k < dims.length; k += 3000) enviar({ kind: 'dims', rows: dims.slice(k, k + 3000) });
  if (entidades) Logger.log('Central atualizada: ' + Object.keys(campanhas).length + ' campanhas, ' + Object.keys(anuncios).length + ' anúncios, ' + dims.length + ' linhas de análise.');
  return rc.length + ra.length + dims.length;
}
function linhaAnuncio(id, a) {
  var ad = a.adGroupAd.ad, nome = ad.name;
  if (!nome && ad.responsiveSearchAd && ad.responsiveSearchAd.headlines) nome = ad.responsiveSearchAd.headlines.slice(0, 3).map(function (h) { return h.text; }).join(' | ');
  if (!nome) nome = (ad.type || 'Anúncio') + ' ' + ad.id;
  return [id, String(a.adGroup.id), nome, a.adGroupAd.status, ad.type, ad.finalUrls && ad.finalUrls.length ? ad.finalUrls[0] : null];
}
function valores(o) { var v = []; for (var k in o) v.push(o[k]); return v; }
function enviar(dados) {
  var corpo = JSON.stringify(dados);
  var ts = String(Math.floor(Date.now() / 1000));
  var r = UrlFetchApp.fetch(CENTRAL, { method: 'post', contentType: 'application/json; charset=utf-8', payload: corpo, headers: { 'X-SI-Ts': ts, 'X-SI-Sig': assinar(ts + '.' + corpo) }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('A central recusou o envio (' + r.getResponseCode() + '): ' + r.getContentText());
}
`;

// Miniatura do criativo: guardada no R2 na primeira vez que é vista, porque o link do Meta expira
async function serveThumb(env: Env, u: User, clientId: string, platform: string, key: string): Promise<Response> {
  const owner = await env.DB.prepare(`SELECT id FROM clients WHERE id = ? AND agency_id = ?${u.role === "cliente" ? " AND id = ?" : ""}`)
    .bind(clientId, u.agency_id, ...(u.role === "cliente" ? [u.client_id] : [])).first();
  if (!owner) return new Response(null, { status: 404 });
  const objKey = `thumb/${clientId}/${platform}/${key}`;
  const cached = env.MEDIA ? await env.MEDIA.get(objKey) : null;
  const send = (body: ReadableStream | ArrayBuffer, type: string) => {
    const r = withHeaders(new Response(body, { headers: { "Content-Type": type } }));
    r.headers.set("Cache-Control", "private, max-age=604800");
    return r;
  };
  if (cached) return send(cached.body, cached.httpMetadata?.contentType || "image/jpeg");
  const row = await env.DB.prepare("SELECT thumb FROM entities WHERE client_id = ? AND platform = ? AND level = 'ad' AND COALESCE(creative_key, external_id) = ? AND thumb IS NOT NULL ORDER BY updated_at DESC LIMIT 1")
    .bind(clientId, platform, key).first<{ thumb: string }>();
  if (!row?.thumb || !/^https:\/\/[a-z0-9.-]+\.(fbcdn\.net|facebook\.com|cdninstagram\.com)\//i.test(row.thumb)) return new Response(null, { status: 404 });
  const r = await fetch(row.thumb);
  const type = r.headers.get("Content-Type") || "";
  if (!r.ok || !type.startsWith("image/")) return new Response(null, { status: 404 });
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 5_000_000) return new Response(null, { status: 404 });
  if (env.MEDIA) await env.MEDIA.put(objKey, buf, { httpMetadata: { contentType: type } });
  return send(buf, type);
}

// Mídia dos criativos do mercado: baixada uma vez da Biblioteca de Anúncios e guardada no R2
async function serveMarket(env: Env, u: User, clientId: string, source: string, adId: string): Promise<Response> {
  const row = await env.DB.prepare(`SELECT a.media_url, a.media_type FROM market_ads a JOIN clients c ON c.id = a.client_id WHERE a.client_id = ? AND a.source = ? AND a.ad_id = ? AND c.agency_id = ?${u.role === "cliente" ? " AND c.id = ?" : ""}`)
    .bind(clientId, source, adId, u.agency_id, ...(u.role === "cliente" ? [u.client_id] : [])).first<{ media_url: string | null; media_type: string | null }>();
  if (!row) return new Response(null, { status: 404 });
  const objKey = `mkt/${clientId}/${source}/${adId}`;
  const send = (body: ReadableStream | ArrayBuffer, type: string) => { const r = withHeaders(new Response(body, { headers: { "Content-Type": type } })); r.headers.set("Cache-Control", "private, max-age=604800"); return r; };
  const cached = env.MEDIA ? await env.MEDIA.get(objKey) : null;
  if (cached) return send(cached.body, cached.httpMetadata?.contentType || "image/jpeg");
  if (!row.media_url || !/^https:\/\/[a-z0-9.-]+\.(fbcdn\.net|facebook\.com|cdninstagram\.com|googleusercontent\.com|ytimg\.com)\//i.test(row.media_url)) return new Response(null, { status: 404 });
  const r = await fetch(row.media_url);
  const type = r.headers.get("Content-Type") || "";
  if (!r.ok || !(type.startsWith("image/") || type.startsWith("video/"))) return new Response(null, { status: 404 });
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 25_000_000) return new Response(null, { status: 404 });
  if (env.MEDIA) await env.MEDIA.put(objKey, buf, { httpMetadata: { contentType: type } });
  return send(buf, type);
}

// Agendamento diário: atualiza os últimos 3 dias do Meta de cada cliente com conta cadastrada
async function dailyMeta(env: Env) {
  if (!env.META_TOKEN) return;
  const until = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
  const since = new Date(Date.parse(until) - 2 * 86400000).toISOString().slice(0, 10);
  const list = await env.DB.prepare("SELECT id, agency_id, meta_ad_account FROM clients WHERE status = 'ativo' AND meta_ad_account IS NOT NULL AND meta_ad_account != ''").all<{ id: string; agency_id: string; meta_ad_account: string }>();
  for (const c of list.results) {
    try { await syncMeta(env, c.id, c.agency_id, c.meta_ad_account, since, until, true); }
    catch (e) { console.error("sync meta", c.id, e); }
  }
}

// A cada 5 minutos: atualiza hoje e ontem de 2 contas por vez (as que estão há mais tempo sem atualizar).
// A estrutura (status, nomes, miniaturas) só na primeira passada de cada hora, para caber no limite do plano gratuito.
async function quickMeta(env: Env, ev: ScheduledController) {
  if (!env.META_TOKEN) return;
  const now = new Date(ev.scheduledTime - 3 * 3600000);
  const until = now.toISOString().slice(0, 10), since = new Date(Date.parse(until) - 86400000).toISOString().slice(0, 10);
  const list = await env.DB.prepare(`SELECT c.id, c.agency_id, c.meta_ad_account, (SELECT MAX(at) FROM sync_log s WHERE s.client_id = c.id AND s.platform = 'meta') last
    FROM clients c WHERE c.status = 'ativo' AND c.meta_ad_account IS NOT NULL AND c.meta_ad_account != '' ORDER BY last IS NOT NULL, last LIMIT 2`).all<{ id: string; agency_id: string; meta_ad_account: string }>();
  const ents = new Date(ev.scheduledTime).getUTCMinutes() < 15;
  for (const c of list.results) {
    try { await syncMeta(env, c.id, c.agency_id, c.meta_ad_account, since, until, ents, true); }
    catch (e) { console.error("sync rápido meta", c.id, e); }
  }
  const mi = new Date(ev.scheduledTime).getUTCMinutes();
  if (mi >= 30 && mi < 35) await histMeta(env);
}

// Histórico do Meta: um pedaço de 30 dias por hora, até o limite de 37 meses que o Meta guarda
async function histMeta(env: Env) {
  const floor = dayAdd(new Date().toISOString().slice(0, 10), -36 * 30);
  const list = await env.DB.prepare(`SELECT c.id, c.agency_id, c.meta_ad_account FROM clients c LEFT JOIN backfill b ON b.client_id = c.id AND b.platform = 'meta'
    WHERE c.status = 'ativo' AND c.meta_ad_account IS NOT NULL AND c.meta_ad_account != '' AND COALESCE(b.done, 0) = 0 ORDER BY b.updated_at IS NOT NULL, b.updated_at LIMIT 1`).all<{ id: string; agency_id: string; meta_ad_account: string }>();
  for (const c of list.results) {
    const w = await histWindow(env, c.id, "meta", floor);
    if (!w) continue;
    try {
      const r = await syncMeta(env, c.id, c.agency_id, c.meta_ad_account, w.de, w.ate, false, false);
      await histAdvance(env, c.id, "meta", w.de, floor, r.linhas);
    } catch (e) { console.error("histórico meta", c.id, e); }
  }
}

export default {
  async scheduled(ev: ScheduledController, env: Env, ctx: ExecutionContext) { ctx.waitUntil(ev.cron === "0 7 * * *" ? dailyMeta(env) : quickMeta(env, ev)); },
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      const mcc = new URL(req.url).pathname.match(/^\/hook\/gmcc\/([0-9a-f-]{36})(?:\/([0-9a-f-]{36}))?(\/code)?$/);
      if (mcc) {
        try { return withHeaders(await hookGoogleMcc(req, env, mcc[1], mcc[2], mcc[3])); }
        catch (e) { if (e instanceof SyntaxError) return withHeaders(new Response("json inválido", { status: 400 })); throw e; }
      }
      const hook = new URL(req.url).pathname.match(/^\/hook\/google\/([0-9a-f-]{36})(\/code)?$/);
      if (hook) {
        try { return withHeaders(await hookGoogle(req, env, hook[1], hook[2])); }
        catch (e) { if (e instanceof SyntaxError) return withHeaders(new Response("json inválido", { status: 400 })); throw e; }
      }
      const email = await verifyAccess(req, env);
      if (!email) return withHeaders(new Response("Acesso restrito.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
      const user = await loadUser(email, env);
      if (!user) {
        await audit(env, req, null, email, "acesso_negado");
        return withHeaders(new Response("Seu e-mail não tem acesso a esta central.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
      }
      const url = new URL(req.url);
      const media = url.pathname.match(/^\/media\/([0-9a-f-]{36})\/(meta|google)\/([0-9A-Za-z_:-]{1,120})$/);
      if (media && req.method === "GET") return await serveThumb(env, user, media[1], media[2], media[3]);
      const mkt = url.pathname.match(/^\/mkt\/([0-9a-f-]{36})\/(meta|google)\/([0-9A-Za-z_-]{1,60})$/);
      if (mkt && req.method === "GET") return await serveMarket(env, user, mkt[1], mkt[2], mkt[3]);
      if (url.pathname.startsWith("/api/")) {
        try {
          return await api(req, env, user, email);
        } catch (e: any) {
          if (e instanceof SyntaxError) return fail(400, "Dados inválidos");
          if (e?.message?.startsWith("Campo") || e?.message?.startsWith("Situa") || e?.message?.startsWith("Tipo") || e?.message?.startsWith("Número") || e?.message?.startsWith("Data") || e?.message?.includes("inválid")) return fail(400, e.message);
          throw e;
        }
      }
      return withHeaders(await env.ASSETS.fetch(req));
    } catch (e) {
      console.error(e);
      return fail(500, "Erro interno");
    }
  },
} satisfies ExportedHandler<Env>;
