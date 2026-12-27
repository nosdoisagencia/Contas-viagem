// jirau (casa e viagem): assinatura pelo Checkout Integrado da InfinitePay.
// Modos:
//   "criar"     -> o app pede um link de pagamento para a casa (plano escolhido)
//   "lembretes" -> chamado 1x por dia pelo agendamento (cabeçalho x-cron): avisa no celular antes e depois do vencimento
//   "confirmar" -> chega pelo aviso da InfinitePay (via banco) ou pela volta do checkout;
//                  confere com a InfinitePay e libera o plano por 30 dias.
// Segredos no Supabase: INFINITEPAY_HANDLE (sua InfiniteTag, sem $), ADMIN_VIAGEM (código da casa que recebe o aviso de venda),
// VAPID_PUBLIC e VAPID_PRIVATE (já usados pelas notificações).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const HANDLE = (Deno.env.get("INFINITEPAY_HANDLE") || "").replace(/^\$/, "").trim();
const ADMIN = (Deno.env.get("ADMIN_VIAGEM") || "").trim();
const APP = "https://nosdoisagencia.github.io/Contas-viagem/casa/";
const API = "https://api.checkout.infinitepay.io";
const RPC_AVISO = Deno.env.get("SUPABASE_URL") + "/rest/v1/rpc/casa_pago?apikey=" + Deno.env.get("SUPABASE_ANON_KEY");
const PLANOS: Record<string, { nome: string; centavos: number }> = {
  essencial: { nome: "Essencial", centavos: 990 },
  premium: { nome: "Premium", centavos: 1590 },
  familia: { nome: "Família", centavos: 2990 },
  // anual: 12 meses pelo preço de 10
  essencial_anual: { nome: "Essencial anual", centavos: 9900 },
  premium_anual: { nome: "Premium anual", centavos: 15900 },
  familia_anual: { nome: "Família anual", centavos: 29900 },
};
// jirau viagem: passe libera uma viagem para o grupo todo; viajante anual libera todas as viagens de quem assinou
const VIAGEM_APP = "https://nosdoisagencia.github.io/Contas-viagem/";
const PLANOS_VIAGEM: Record<string, { nome: string; centavos: number }> = {
  viagem_solo: { nome: "Viagem individual", centavos: 790 },   // 1 pessoa
  viagem_grupo: { nome: "Viagem em grupo", centavos: 1490 },   // 2 ou mais pessoas
  viagem_passe: { nome: "Passe da viagem", centavos: 990 },    // antigo, mantido para pedidos já abertos
  viagem_anual: { nome: "Viajante anual", centavos: 3990 },    // antigo
};
const base = (id: string) => id.replace(/_anual$/, "");
const diasDe = (id: string) => (id.endsWith("_anual") ? 365 : 30);
const DIAS = 30;
// Oferta de boas-vindas: o 1º mês do Premium sai por metade do preço na primeira assinatura (Premium R$ 7,95, Essencial R$ 4,95) da casa. Depois, preço normal.
const PROMO: Record<string, number> = { premium: 795, essencial: 495, premium_anual: 12900, essencial_anual: 7900, familia_anual: 24900 }; // 1ª assinatura: metade no 1º mês ou desconto extra no anual
try { webpush.setVapidDetails("mailto:contato@contasdacasa.app", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!); } catch { /* sem push */ }

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const brl = (c: number) => "R$ " + (c / 100).toFixed(2).replace(".", ",");
const dataBR = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);

async function push(viagem: string, msg: { title: string; body: string }) {
  if (!viagem) return;
  const { data } = await sb.from("casa_push").select("*").eq("viagem", viagem);
  for (const s of data || []) {
    try { await webpush.sendNotification(s.sub, JSON.stringify({ ...msg, url: APP + "#" + viagem, tag: "plano" })); }
    catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await sb.from("casa_push").delete().eq("endpoint", s.endpoint); }
  }
}

async function criarViagem(alvo: string, plano: string, volta: string) {
  if (!PLANOS_VIAGEM[plano]) return json({ erro: "Plano inválido." }, 400);
  if (!HANDLE) return json({ erro: "Pagamento ainda não configurado." }, 503);
  if (plano !== "viagem_anual") {
    if (!/^[a-z0-9]{4,20}$/.test(alvo)) return json({ erro: "Viagem inválida." }, 400);
    const { data: meta } = await sb.from("pessoas").select("id").eq("viagem", alvo).eq("id", "_viagem").maybeSingle();
    if (!meta) return json({ erro: "Viagem não encontrada." }, 404);
    // o preço segue o tamanho do grupo: 2 ou mais pessoas é sempre Grupo
    if (plano === "viagem_solo" || plano === "viagem_grupo") {
      const { count } = await sb.from("pessoas").select("id", { count: "exact", head: true }).eq("viagem", alvo).neq("id", "_viagem");
      plano = (count || 0) >= 2 ? "viagem_grupo" : "viagem_solo";
    }
  } else if (!/^vj[a-z0-9]{8,24}$/.test(alvo)) return json({ erro: "Assinatura inválida." }, 400);
  const p = PLANOS_VIAGEM[plano];
  const trip = /^[a-z0-9]{4,20}$/.test(volta) ? volta : (plano !== "viagem_anual" ? alvo : "");
  const order_nsu = `${alvo}-${plano}-${Date.now().toString(36)}`;
  await sb.from("casa_pagamentos").insert({ order_nsu, viagem: alvo, plano, valor: p.centavos, status: "criado" });
  const r = await fetch(API + "/links", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle: HANDLE, order_nsu, items: [{ quantity: 1, price: p.centavos, description: `jirau viagem · ${p.nome}` }],
      redirect_url: VIAGEM_APP + "?pago=" + alvo + (trip ? "#" + trip : ""), webhook_url: RPC_AVISO }),
  });
  const t = await r.text(); let d: any = {}; try { d = JSON.parse(t); } catch { /* texto */ }
  const url = d.url || d.link || d.checkout_url || d.payment_url || (t.match(/https:\/\/[^"\s]+/) || [])[0];
  if (!r.ok || !url) { console.log("InfinitePay links", r.status, t.slice(0, 300)); return json({ erro: "Não foi possível abrir o pagamento agora." }, 502); }
  await sb.from("casa_pagamentos").update({ link: url }).eq("order_nsu", order_nsu);
  return json({ url, order_nsu, valor: p.centavos });
}

async function liberarViagem(pg: any, b: any, c: any, transaction_nsu: string, slug: string) {
  const ate = pg.plano === "viagem_anual" ? new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10) : null;
  const { data: marcou } = await sb.from("casa_pagamentos").update({ status: "pago", transaction_nsu, slug, recibo: b.recibo || b.receipt_url || null, metodo: c.capture_method || b.metodo || null, pago_em: new Date().toISOString(), ate })
    .eq("order_nsu", pg.order_nsu).neq("status", "pago").select("order_nsu");
  if (!marcou || !marcou.length) return json({ ok: true, ja: true });
  if (pg.plano !== "viagem_anual") {
    const { data: meta } = await sb.from("pessoas").select("pix").eq("viagem", pg.viagem).eq("id", "_viagem").maybeSingle();
    let cfg: any = {}; try { cfg = JSON.parse(meta?.pix || "{}"); } catch { cfg = {}; }
    await sb.from("pessoas").update({ pix: JSON.stringify({ ...cfg, plano: "passe", tipo: pg.plano, plano_em: new Date().toISOString() }) }).eq("viagem", pg.viagem).eq("id", "_viagem");
  }
  if (ADMIN) await push(ADMIN, { title: "Nova venda no jirau viagem ✈️", body: `${PLANOS_VIAGEM[pg.plano].nome} · ${brl(pg.valor)}${c.capture_method ? " no " + (c.capture_method === "pix" ? "Pix" : "cartão") : ""}` });
  return json({ ok: true, ate, plano: pg.plano });
}

async function viajante(token: string) {
  if (!/^vj[a-z0-9]{8,24}$/.test(token)) return json({ ate: null });
  const hoje = new Date().toISOString().slice(0, 10);
  const { data } = await sb.from("casa_pagamentos").select("ate").eq("viagem", token).eq("plano", "viagem_anual").eq("status", "pago").order("ate", { ascending: false }).limit(1);
  const ate = data && data[0] && data[0].ate >= hoje ? data[0].ate : null;
  return json({ ate });
}

async function criar(viagem: string, plano: string) {
  const p = PLANOS[plano];
  if (!p) return json({ erro: "Plano inválido." }, 400);
  if (!HANDLE) return json({ erro: "Pagamento ainda não configurado." }, 503);
  if (!/^[a-z0-9]{4,20}$/.test(viagem)) return json({ erro: "Casa inválida." }, 400);
  const { data: cfg } = await sb.from("casa").select("id,dados").eq("viagem", viagem).eq("id", "cfg").maybeSingle();
  if (!cfg) return json({ erro: "Casa não encontrada." }, 404);
  // a oferta vale só para quem nunca pagou: sem assinatura registrada na casa e sem pagamento confirmado
  let centavos = p.centavos, promo = false;
  if (PROMO[plano] && !(cfg.dados as any)?.assinado_em) {
    const { count } = await sb.from("casa_pagamentos").select("order_nsu", { count: "exact", head: true }).eq("viagem", viagem).eq("status", "pago");
    if (!count) { centavos = PROMO[plano]; promo = true; }
  }
  const order_nsu = `${viagem}-${plano}-${Date.now().toString(36)}`;
  await sb.from("casa_pagamentos").insert({ order_nsu, viagem, plano, valor: centavos, status: "criado" });
  const r = await fetch(API + "/links", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      handle: HANDLE, order_nsu,
      items: [{ quantity: 1, price: centavos, description: promo ? (plano.endsWith("_anual") ? `jirau · ${p.nome} · 1ª assinatura com desconto` : `jirau · ${p.nome} · 1º mês pela metade`) : `jirau · ${p.nome} (${diasDe(plano)} dias)` }],
      redirect_url: APP + "?pago=" + viagem,
      webhook_url: RPC_AVISO,
    }),
  });
  const t = await r.text(); let d: any = {}; try { d = JSON.parse(t); } catch { /* texto */ }
  const url = d.url || d.link || d.checkout_url || d.payment_url || (t.match(/https:\/\/[^"\s]+/) || [])[0];
  if (!r.ok || !url) { console.log("InfinitePay links", r.status, t.slice(0, 300)); return json({ erro: "Não foi possível abrir o pagamento agora." }, 502); }
  await sb.from("casa_pagamentos").update({ link: url }).eq("order_nsu", order_nsu);
  return json({ url, order_nsu, valor: centavos, promo });
}

async function confirmar(b: any) {
  const order_nsu = String(b.order_nsu || ""), transaction_nsu = String(b.transaction_nsu || ""), slug = String(b.slug || b.invoice_slug || "");
  if (!order_nsu || !transaction_nsu || !slug) return json({ ok: false, erro: "Dados incompletos." }, 400);
  const { data: pg } = await sb.from("casa_pagamentos").select("*").eq("order_nsu", order_nsu).maybeSingle();
  if (!pg) return json({ ok: false, erro: "Pedido não encontrado." }, 404);
  if (pg.status === "pago") return json({ ok: true, ja: true, ate: pg.ate });
  const r = await fetch(API + "/payment_check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handle: HANDLE, order_nsu, transaction_nsu, slug }) });
  const c: any = await r.json().catch(() => ({}));
  const pago = Number(c.paid_amount ?? c.amount ?? 0);
  if (!c.success || !c.paid || pago < pg.valor) { console.log("payment_check", JSON.stringify(c).slice(0, 300)); return json({ ok: false, pendente: true }); }
  if (String(pg.plano).startsWith("viagem_")) return await liberarViagem(pg, b, c, transaction_nsu, slug);
  // libera o plano: soma 30 dias (365 no anual) a partir de hoje ou do fim do período atual, o que vier depois
  const { data: row } = await sb.from("casa").select("dados").eq("viagem", pg.viagem).eq("id", "cfg").maybeSingle();
  const cfg = (row?.dados || {}) as Record<string, any>;
  const hoje = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  const plano0 = base(pg.plano);
  const base0 = cfg.plano === plano0 && cfg.plano_ate && cfg.plano_ate > hoje ? cfg.plano_ate : hoje;
  const ate = new Date(Date.parse(base0 + "T12:00:00Z") + diasDe(pg.plano) * 864e5).toISOString().slice(0, 10);
  const { data: marcou } = await sb.from("casa_pagamentos").update({ status: "pago", transaction_nsu, slug, recibo: b.recibo || b.receipt_url || null, metodo: c.capture_method || b.metodo || null, pago_em: new Date().toISOString(), ate })
    .eq("order_nsu", order_nsu).neq("status", "pago").select("order_nsu");
  if (!marcou || !marcou.length) return json({ ok: true, ja: true });
  await sb.from("casa").update({ dados: { ...cfg, plano: plano0, ciclo: pg.plano.endsWith("_anual") ? "anual" : "mensal", plano_ate: ate, assinado_em: cfg.assinado_em || new Date().toISOString(), renovar: true, promo_ate: pg.valor < (PLANOS[pg.plano]?.centavos || 0) ? ate : (cfg.promo_ate && cfg.promo_ate >= hoje ? cfg.promo_ate : null) }, atualizado_em: new Date().toISOString() }).eq("viagem", pg.viagem).eq("id", "cfg");
  const nome = PLANOS[pg.plano]?.nome || pg.plano;
  await push(pg.viagem, { title: `${nome} liberado ✨`, body: `Pagamento confirmado. Aproveitem tudo até ${dataBR(ate)}.` });
  if (ADMIN && ADMIN !== pg.viagem) await push(ADMIN, { title: "Nova assinatura 💰", body: `${nome} · ${brl(pg.valor)}${c.capture_method ? " no " + (c.capture_method === "pix" ? "Pix" : "cartão") : ""}` });
  return json({ ok: true, ate });
}

const CARENCIA = 3; // dias de tolerância depois do vencimento
async function lembretes() {
  const hoje = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  const dif = (a: string) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(hoje + "T12:00:00Z")) / 864e5);
  const fim = (a: string) => dataBR(new Date(Date.parse(a + "T12:00:00Z") + CARENCIA * 864e5).toISOString());
  const { data } = await sb.from("casa").select("viagem,dados").eq("id", "cfg");
  let n = 0;
  for (const r of data || []) {
    const c = (r.dados || {}) as Record<string, any>;
    if (!PLANOS[c.plano] || !c.plano_ate) continue;
    const d = dif(c.plano_ate), nome = PLANOS[c.plano].nome, promo = c.promo_ate && c.promo_ate === c.plano_ate;
    if (c.renovar === false) { if (d === 0) { await push(r.viagem, { title: `Seu ${nome} termina hoje`, body: "Como combinado, não renovamos. Se mudar de ideia, é só assinar de novo no app." }); n++; } continue; }
    const msg = d === 3 ? (promo ? { title: "Seu 1º mês com desconto acaba em 3 dias", body: `Para continuar com tudo, o ${nome} fica ${brl(PLANOS[c.plano].centavos)} por mês. Sem fidelidade.` } : { title: `Seu ${nome} vence em 3 dias`, body: "Renove em um toque, no Pix ou no cartão." })
      : d === 0 ? { title: `Seu ${nome} vence hoje`, body: "Renove em um toque para continuar com tudo liberado." }
      : d === -1 ? { title: `Seu ${nome} venceu`, body: `Vocês têm até ${fim(c.plano_ate)} para renovar sem perder nada.` }
      : d === -CARENCIA ? { title: "Último dia para renovar", body: `Amanhã os recursos ${nome} são pausados. Os dados de vocês continuam salvos.` }
      : null;
    if (msg) { await push(r.viagem, msg); n++; }
  }
  return json({ avisados: n });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  try {
    if (b.modo === "criar" && String(b.plano || "").startsWith("viagem_")) return await criarViagem(String(b.viagem || ""), String(b.plano), String(b.volta || ""));
    if (b.modo === "criar") return await criar(String(b.viagem || ""), String(b.plano || "premium"));
    if (b.modo === "viajante") return await viajante(String(b.token || ""));
    if (b.modo === "confirmar") return await confirmar(b);
    if (b.modo === "oferta") return json({ promo: true, plano: "premium", valor: PROMO.premium, planos: PROMO, viagem: PLANOS_VIAGEM });
    if (b.modo === "lembretes") { if (!Deno.env.get("CRON_SECRET") || req.headers.get("x-cron") !== Deno.env.get("CRON_SECRET")) return json({ erro: "Não autorizado." }, 401); return await lembretes(); }
    return json({ erro: "Modo desconhecido." }, 400);
  } catch (e) { console.log("erro", String(e)); return json({ erro: "Falha no pagamento." }, 500); }
});
