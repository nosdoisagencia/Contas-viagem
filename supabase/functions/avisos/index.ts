// Contas da casa: envia notificações para o celular (Web Push).
// Modos: "diario" (resumo do dia, chamado pelo agendamento), "evento" (alguém marcou algo),
// "convite" (convidado lançou ou confirmou), "teste" (botão de teste no app),
// "novidade" (aviso para todos os celulares, enviado pelo painel por um administrador).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
webpush.setVapidDetails("mailto:contato@contasdacasa.app", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);
const APP = "https://nosdoisagencia.github.io/Contas-viagem/casa/";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const brl = (v: number) => "R$ " + (Math.round(v * 100) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".");

async function enviar(viagem: string, msg: { title: string; body: string; url?: string; tag?: string }, exceto?: string, so?: (p: string | null) => boolean) {
  const { data } = await sb.from("casa_push").select("*").eq("viagem", viagem);
  let n = 0;
  for (const s of data || []) {
    if (exceto && s.pessoa === exceto) continue;
    if (so && !so(s.pessoa ?? null)) continue;
    try { await webpush.sendNotification(s.sub, JSON.stringify({ ...msg, url: msg.url || APP + "#" + viagem })); n++; }
    catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await sb.from("casa_push").delete().eq("endpoint", s.endpoint); }
  }
  return n;
}

// datas no horário de Manaus (UTC-4)
const agora = () => new Date(Date.now() - 4 * 3600e3);
const ymOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const addM = (m: string, k: number) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 1 + k, 1)); return ymOf(d); };
const diffM = (a: string, b: string) => { const [y1, m1] = a.split("-").map(Number), [y2, m2] = b.split("-").map(Number); return (y2 - y1) * 12 + (m2 - m1); };
const lastDay = (m: string) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };

type Row = { id: string; tipo: string; dados: Record<string, any> };
// "só minha": a conta marcada com so=pessoa só entra nos avisos dessa pessoa
function contasDoDia(rows0: Row[], pessoa: string | null = null) {
  const rows = rows0.filter((r) => !r.dados?.so || r.dados.so === pessoa);
  const hoje = agora(), m = ymOf(hoje), d = hoje.getUTCDate();
  const of = (t: string) => rows.filter((r) => r.tipo === t);
  const pag = (k: string) => (rows.find((r) => r.id === k)?.dados) || {};
  const its: { nome: string; valor: number | null; dia: number; pago: boolean }[] = [];
  const dueDay = (p: any, dia: number) => p.venc && String(p.venc).slice(0, 7) === m ? Number(String(p.venc).slice(8, 10)) : Math.min(dia || 10, lastDay(m));
  for (const c of of("conta")) {
    const x = c.dados; if (x.ativa === false || x.cartao || (x.desde && x.desde > m) || (x.ate && x.ate < m)) continue;
    const ag = Array.isArray(x.agenda) && x.agenda.length ? x.agenda : null, agv = ag ? ag.find((y: any) => y.m === m) : null;
    if (ag && !agv) continue; // datas personalizadas: só nos meses escolhidos
    const fq = +x.freq || 1; if (!ag && fq > 1 && x.desde && ((diffM(x.desde, m) % fq) + fq) % fq !== 0) continue; // conta anual/semestral: só no mês em que vence
    const p = pag(`pag:${c.id}:${m}`); its.push({ nome: x.nome, valor: p.valor ?? (agv ? agv.v : undefined) ?? x.valor ?? null, dia: dueDay(p, x.dia), pago: !!p.pago });
  }
  for (const u of of("unica")) { const x = u.dados; if (!x.venc || String(x.venc).slice(0, 7) !== m) continue; const p = pag(`pag:${u.id}`); its.push({ nome: x.nome, valor: x.valor ?? null, dia: Number(String(x.venc).slice(8, 10)), pago: !!p.pago }); }
  for (const k of of("cartao")) {
    const parc = of("compra").filter((c) => !c.dados.pendente && c.dados.cartao === k.id).map((c) => { const i = diffM(c.dados.m1, m) + 1; return i >= 1 && i <= c.dados.n ? c.dados.valor / c.dados.n : 0; }).reduce((a, b) => a + b, 0);
    const gas = of("gasto").filter((g) => g.dados.cartao === k.id && String(g.dados.data).slice(0, 7) === m).reduce((a, g) => a + (+g.dados.valor || 0), 0);
    const cts = of("conta").filter((c) => c.dados.cartao === k.id && c.dados.ativa !== false && (!c.dados.desde || c.dados.desde <= m) && (!c.dados.ate || c.dados.ate >= m)).filter((c) => { const ag = Array.isArray(c.dados.agenda) && c.dados.agenda.length ? c.dados.agenda : null; if (ag) return ag.some((y: any) => y.m === m); const fq = +c.dados.freq || 1; return fq === 1 || !c.dados.desde || ((diffM(c.dados.desde, m) % fq) + fq) % fq === 0; }).reduce((a, c) => a + (+c.dados.valor || 0), 0);
    const p = pag(`pag:fat-${k.id}:${m}`), tot = p.valor ?? (parc + gas + cts);
    if (!tot && !p.pago) continue;
    its.push({ nome: "Fatura " + k.dados.nome, valor: tot || null, dia: dueDay(p, k.dados.dia), pago: !!(p.pago || p.recebido) });
  }
  const ab = its.filter((x) => !x.pago);
  return { hoje: ab.filter((x) => x.dia === d), amanha: ab.filter((x) => x.dia === d + 1), atrasadas: ab.filter((x) => x.dia < d) };
}
const lista = (xs: { nome: string; valor: number | null }[]) => xs.map((x) => x.nome + (x.valor ? ` (${brl(x.valor)})` : "")).join(", ");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any = {}; try { b = await req.json(); } catch { /* vazio */ }
  const modo = b.modo || "diario";

  if (modo === "diario") {
    if (req.headers.get("x-cron") !== Deno.env.get("CRON_SECRET")) return json({ erro: "não autorizado" }, 401);
    const { data: subs } = await sb.from("casa_push").select("viagem,pessoa");
    const casas: string[] = Array.from(new Set((subs || []).map((s: any) => String(s.viagem))));
    let enviados = 0;
    for (const v of casas) {
      const { data: rows } = await sb.from("casa").select("id,tipo,dados").eq("viagem", v);
      const pessoas: (string | null)[] = Array.from(new Set((subs || []).filter((s: any) => String(s.viagem) === v).map((s: any) => s.pessoa ?? null)));
      for (const pe of pessoas) {
        const r = contasDoDia((rows || []) as Row[], pe), partes: string[] = [];
        if (r.hoje.length) partes.push("Vence hoje: " + lista(r.hoje));
        if (r.amanha.length) partes.push("Amanhã: " + lista(r.amanha));
        if (r.atrasadas.length) partes.push(`${r.atrasadas.length} atrasada${r.atrasadas.length > 1 ? "s" : ""}: ` + lista(r.atrasadas));
        if (partes.length) enviados += await enviar(v, { title: r.hoje.length ? "Conta vencendo hoje" : r.atrasadas.length ? "Tem conta atrasada" : "Conta vence amanhã", body: partes.join(" · "), tag: "diario" }, undefined, (p) => p === pe);
      }
    }
    return json({ casas: casas.length, enviados });
  }

  if (modo === "teste") {
    if (!b.viagem) return json({ erro: "falta a casa" }, 400);
    const n = await enviar(b.viagem, { title: "Notificações ligadas", body: "É assim que os avisos das contas vão chegar no seu celular.", tag: "teste" });
    return json({ enviados: n });
  }

  if (modo === "evento") {
    if (!b.viagem || !b.texto) return json({ erro: "faltam dados" }, 400);
    const { data: cfg } = await sb.from("casa").select("id").eq("viagem", b.viagem).eq("id", "cfg").maybeSingle();
    if (!cfg) return json({ erro: "casa não encontrada" }, 404);
    const n = await enviar(b.viagem, { title: String(b.titulo || "Contas da casa").slice(0, 60), body: String(b.texto).slice(0, 160), tag: "evento" }, b.de);
    return json({ enviados: n });
  }

  if (modo === "convite") {
    const { data: cv } = await sb.from("casa").select("viagem,dados").eq("tipo", "convite").eq("id", "conv:" + String(b.t || "")).maybeSingle();
    if (!cv) return json({ erro: "convite não encontrado" }, 404);
    const quem = cv.dados.nome || "O convidado";
    if (b.acao === "recebi") return json({ enviados: await enviar(cv.viagem, { title: `${quem} confirmou que recebeu`, body: `Pagamento de ${b.mes || "este mês"} confirmado no cartão compartilhado.`, tag: "convite" }) });
    const { data: pend } = await sb.from("casa").select("id,dados").eq("viagem", cv.viagem).eq("tipo", "compra");
    let n = 0;
    for (const c of (pend || []).filter((x) => x.dados.pendente && !x.dados.notificado && x.dados.cartao === cv.dados.cartao)) {
      const d = c.dados, val = d.n > 1 ? `${d.n}× de ${brl(d.valor / d.n)}` : brl(d.valor);
      n += await enviar(cv.viagem, { title: `${quem} lançou uma conta`, body: `${d.desc}: ${val}. Abra o app para aceitar ou recusar.`, tag: "convite-" + c.id });
      await sb.from("casa").update({ dados: { ...d, notificado: true } }).eq("viagem", cv.viagem).eq("id", c.id);
    }
    return json({ enviados: n });
  }
  if (modo === "novidade") {
    // só administrador: confere o login de quem chamou pelo próprio banco (is_admin)
    const auth = req.headers.get("authorization") || "";
    const u = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: adm } = await u.rpc("is_admin");
    if (adm !== true) return json({ erro: "não autorizado" }, 401);
    const titulo = String(b.titulo || "").trim().slice(0, 60), texto = String(b.texto || "").trim().slice(0, 160);
    if (!titulo || !texto) return json({ erro: "faltam título e texto" }, 400);
    const q = b.abrir === "ajuda" ? "?ajuda=1" : "";
    const { data: subs } = await sb.from("casa_push").select("viagem");
    const casas: string[] = Array.from(new Set((subs || []).map((s: any) => String(s.viagem))));
    if (b.previa) return json({ casas: casas.length, celulares: (subs || []).length });
    let n = 0;
    for (const v of casas) n += await enviar(v, { title: titulo, body: texto, url: APP + q + "#" + v, tag: "novidade" });
    return json({ casas: casas.length, enviados: n });
  }
  return json({ erro: "modo desconhecido" }, 400);
});
