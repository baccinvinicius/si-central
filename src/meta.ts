// Sincronização do Meta Ads pela API de Marketing (token de usuário do sistema, só leitura).
// Grava campanhas, conjuntos, anúncios com a miniatura do criativo e as métricas por dia.

const GRAPH = "https://graph.facebook.com/v23.0";
// Ações somadas como resultado: conversas iniciadas, cadastros e contatos
const RESULT_ACTIONS = ["onsite_conversion.messaging_conversation_started_7d", "lead", "contact_total"];

export interface MetaEnv { DB: D1Database; META_TOKEN?: string }

async function graph(env: MetaEnv, path: string, params: Record<string, string>): Promise<any[]> {
  if (!env.META_TOKEN) throw new Error("Meta não conectado: falta o token");
  const out: any[] = [];
  let url: string | null = `${GRAPH}/${path}?${new URLSearchParams({ ...params, access_token: env.META_TOKEN })}`;
  for (let page = 0; url && page < 20; page++) {
    const r = await fetch(url);
    const body = (await r.json()) as any;
    // Conta grande: o Meta pede menos dados por página. Reduz o lote e tenta a mesma página de novo.
    if (body?.error && /reduce the amount of data/i.test(body.error.message || "")) {
      const nu: URL = new URL(url); const lim = Number(nu.searchParams.get("limit") || 25);
      if (lim > 10) { nu.searchParams.set("limit", String(Math.floor(lim / 2))); url = nu.toString(); continue; }
    }
    if (!r.ok || body.error) throw new Error(`Meta respondeu: ${body?.error?.message || r.status}`);
    out.push(...(body.data || []));
    url = body.paging?.next || null;
  }
  return out;
}

function creativeKey(c: any): string | null {
  if (!c) return null;
  const s = c.object_story_spec || {};
  const afs = c.asset_feed_spec || {};
  const k = c.video_id || s.video_data?.video_id || afs.videos?.[0]?.video_id ||
    c.image_hash || s.link_data?.image_hash || s.photo_data?.image_hash || afs.images?.[0]?.hash ||
    s.link_data?.child_attachments?.[0]?.image_hash;
  return k ? `m_${k}` : c.id ? `c_${c.id}` : null;
}
function creativeText(c: any): string | null {
  if (!c) return null;
  const s = c.object_story_spec || {};
  const afs = c.asset_feed_spec || {};
  return c.body || s.link_data?.message || s.video_data?.message || afs.bodies?.[0]?.text || c.title || null;
}

const sumActions = (list: any[] | undefined) => (list || []).filter((a) => RESULT_ACTIONS.includes(a.action_type)).reduce((t, a) => t + Number(a.value || 0), 0);

export async function syncMeta(env: MetaEnv, clientId: string, agencyId: string, account: string, since: string, until: string, withEntities: boolean, light = false) {
  const act = `act_${account.replace(/^act_/, "").replace(/\D/g, "")}`;
  const stmts: D1PreparedStatement[] = [];
  const ent = `INSERT INTO entities (client_id, agency_id, platform, level, external_id, parent_id, name, status, kind, url, thumb, creative_key, body, created_time)
    SELECT ?, ?, 'meta', ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'),
      json_extract(value,'$[5]'), json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]'), json_extract(value,'$[9]')
    FROM json_each(?) WHERE true
    ON CONFLICT (client_id, platform, level, external_id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, status=excluded.status, kind=excluded.kind,
      url=excluded.url, thumb=COALESCE(excluded.thumb, entities.thumb), creative_key=COALESCE(excluded.creative_key, entities.creative_key),
      body=COALESCE(excluded.body, entities.body), created_time=COALESCE(excluded.created_time, entities.created_time), updated_at=datetime('now')
      WHERE entities.parent_id IS NOT excluded.parent_id OR entities.name IS NOT excluded.name OR entities.status IS NOT excluded.status OR entities.kind IS NOT excluded.kind OR entities.url IS NOT excluded.url OR entities.thumb IS NOT COALESCE(excluded.thumb, entities.thumb) OR entities.creative_key IS NOT COALESCE(excluded.creative_key, entities.creative_key) OR entities.body IS NOT COALESCE(excluded.body, entities.body) OR entities.created_time IS NOT COALESCE(excluded.created_time, entities.created_time)`;
  const push = (level: string, rows: unknown[][]) => { for (let i = 0; i < rows.length; i += 400) stmts.push(env.DB.prepare(ent).bind(clientId, agencyId, level, JSON.stringify(rows.slice(i, i + 400)))); };

  if (withEntities) {
    const [camps, sets, ads] = await Promise.all([
      graph(env, `${act}/campaigns`, { fields: "id,name,effective_status,objective,created_time", limit: "500" }),
      graph(env, `${act}/adsets`, { fields: "id,name,campaign_id,effective_status,created_time", limit: "500" }),
      graph(env, `${act}/ads`, { fields: "id,name,adset_id,effective_status,created_time,creative.thumbnail_width(480).thumbnail_height(480){id,thumbnail_url,image_url,image_hash,video_id,object_type,title,body,object_story_spec,asset_feed_spec}", limit: "50" }),
    ]);
    push("campaign", camps.map((c) => [c.id, null, c.name, c.effective_status, c.objective, null, null, null, null, c.created_time?.slice(0, 10)]));
    push("adset", sets.map((s) => [s.id, s.campaign_id, s.name, s.effective_status, null, null, null, null, null, s.created_time?.slice(0, 10)]));
    push("ad", ads.map((a) => {
      const c = a.creative;
      return [a.id, a.adset_id, a.name, a.effective_status, c?.object_type || null, null, c?.image_url || c?.thumbnail_url || null, creativeKey(c), creativeText(c)?.slice(0, 1500) || null, a.created_time?.slice(0, 10)];
    }));
  }

  const rows = await graph(env, `${act}/insights`, {
    level: "ad", time_increment: "1", time_range: JSON.stringify({ since, until }), limit: "500",
    fields: "ad_id,campaign_id,date_start,spend,impressions,clicks,actions",
  });
  const adRows: unknown[][] = [];
  const campAgg = new Map<string, number[]>();
  for (const r of rows) {
    const conv = sumActions(r.actions);
    const v = [Number(r.spend || 0), Number(r.impressions || 0), Number(r.clicks || 0), conv];
    adRows.push([r.ad_id, r.date_start, ...v, 0]);
    const k = `${r.campaign_id}|${r.date_start}`;
    const cur = campAgg.get(k) || [0, 0, 0, 0];
    campAgg.set(k, cur.map((x, i) => x + v[i]));
  }
  const campRows = [...campAgg].map(([k, v]) => { const [id, d] = k.split("|"); return [id, d, ...v, 0]; });
  const st = `INSERT INTO stats_daily (client_id, agency_id, platform, level, external_id, date, spend, impressions, clicks, conversions, conv_value)
    SELECT ?, ?, 'meta', ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]')
    FROM json_each(?) WHERE true
    ON CONFLICT (client_id, platform, level, external_id, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, conversions=excluded.conversions, conv_value=excluded.conv_value
      WHERE stats_daily.spend IS NOT excluded.spend OR stats_daily.impressions IS NOT excluded.impressions OR stats_daily.clicks IS NOT excluded.clicks OR stats_daily.conversions IS NOT excluded.conversions OR stats_daily.conv_value IS NOT excluded.conv_value`;
  // Substitui o período inteiro (remove cargas semanais ou antigas antes de gravar o dia a dia)
  // Grava só o que mudou e apaga só as linhas do período que não vieram mais (economiza gravações no D1)
  for (const [level, list] of [["ad", adRows], ["campaign", campRows]] as const) {
    for (let i = 0; i < list.length; i += 1500) stmts.push(env.DB.prepare(st).bind(clientId, agencyId, level, JSON.stringify(list.slice(i, i + 1500))));
    stmts.push(env.DB.prepare(`DELETE FROM stats_daily WHERE client_id = ? AND platform = 'meta' AND level = ? AND date BETWEEN ? AND ?
      AND external_id || '|' || date NOT IN (SELECT json_extract(value,'$[0]') || '|' || json_extract(value,'$[1]') FROM json_each(?))`).bind(clientId, level, since, until, JSON.stringify(list.map((r) => [r[0], r[1]]))));
  }
  stmts.push(env.DB.prepare(`INSERT INTO ad_daily (client_id, agency_id, platform, date, spend, impressions, clicks)
    SELECT client_id, agency_id, 'meta', date, SUM(spend), SUM(impressions), SUM(clicks) FROM stats_daily
    WHERE client_id = ? AND platform = 'meta' AND level = 'campaign' AND date BETWEEN ? AND ? GROUP BY date
    ON CONFLICT (client_id, platform, date) DO UPDATE SET spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks
      WHERE ad_daily.spend IS NOT excluded.spend OR ad_daily.impressions IS NOT excluded.impressions OR ad_daily.clicks IS NOT excluded.clicks`).bind(clientId, since, until));
  // Públicos: idade e gênero, posicionamento e região, por semana
  const dims: unknown[][] = [];
  const brk: [string, string, (r: any) => [string, string]][] = [
    ["age_gender", "age,gender", (r) => [`${r.age}|${r.gender}`, `${r.age} ${r.gender}`]],
    ["placement", "publisher_platform,platform_position", (r) => [`${r.publisher_platform}|${r.platform_position}`, `${r.publisher_platform} ${r.platform_position}`]],
    ["region", "region", (r) => [String(r.region), String(r.region)]],
  ];
  for (const [dim, b, key] of light ? [] : brk) {
    try {
      const rows = await graph(env, `${act}/insights`, { level: "account", time_increment: "7", breakdowns: b, time_range: JSON.stringify({ since, until }), limit: "500", fields: "spend,impressions,clicks,actions" });
      for (const r of rows) { const [k, l] = key(r); dims.push([dim, k, l, null, r.date_start, Number(r.spend || 0), Number(r.impressions || 0), Number(r.clicks || 0), sumActions(r.actions)]); }
    } catch (e) { console.error("meta breakdown", dim, e); }
  }
  const dsql = `INSERT INTO dims (client_id, agency_id, platform, dim, key, label, extra, period, spend, impressions, clicks, conversions)
    SELECT ?, ?, 'meta', json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'),
      json_extract(value,'$[5]'), json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]') FROM json_each(?) WHERE true
    ON CONFLICT (client_id, platform, dim, key, period) DO UPDATE SET label=excluded.label, spend=excluded.spend, impressions=excluded.impressions, clicks=excluded.clicks, conversions=excluded.conversions
      WHERE dims.label IS NOT excluded.label OR dims.spend IS NOT excluded.spend OR dims.impressions IS NOT excluded.impressions OR dims.clicks IS NOT excluded.clicks OR dims.conversions IS NOT excluded.conversions`;
  for (let i = 0; i < dims.length; i += 1000) stmts.push(env.DB.prepare(dsql).bind(clientId, agencyId, JSON.stringify(dims.slice(i, i + 1000))));
  stmts.push(env.DB.prepare("INSERT INTO sync_log (client_id, agency_id, platform, ads_count) VALUES (?, ?, 'meta', ?)").bind(clientId, agencyId, adRows.length));
  await env.DB.batch(stmts);
  return { linhas: adRows.length };
}
