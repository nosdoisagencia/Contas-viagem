-- Contas da viagem: cole tudo isto no Supabase > SQL Editor > New query e clique em Run.

-- Código da viagem: só quem tiver este código (vem no link) lê e edita os dados.
create or replace function public.codigo_viagem() returns text
language sql stable as $$
  select coalesce(current_setting('request.headers', true)::json->>'x-viagem', '')
$$;

create table if not exists public.pessoas (
  viagem text not null,
  id text not null,
  nome text not null,
  pix text default '',
  primary key (viagem, id)
);

create table if not exists public.despesas (
  viagem text not null,
  id text not null,
  ordem int default 0,
  descricao text not null,
  quando text default '',
  valor numeric,
  pagou text default '',
  modo text default 'pessoa',
  quem text[] default '{}',
  recibos jsonb default '[]',
  atualizado_por text default '',
  atualizado_em timestamptz default now(),
  primary key (viagem, id)
);

create table if not exists public.pagamentos (
  viagem text not null,
  id text not null,
  de text not null,
  para text not null,
  valor numeric not null,
  status text default 'enviado',
  marcado_por text default '',
  criado_em timestamptz default now(),
  confirmado_em timestamptz,
  primary key (viagem, id)
);

create table if not exists public.historico (
  id bigserial primary key,
  viagem text not null,
  quem text default '',
  acao text not null,
  em timestamptz default now()
);

alter table public.pessoas enable row level security;
alter table public.despesas enable row level security;
alter table public.pagamentos enable row level security;
alter table public.historico enable row level security;

drop policy if exists viagem on public.pessoas;
drop policy if exists viagem on public.despesas;
drop policy if exists viagem on public.pagamentos;
drop policy if exists viagem on public.historico;
create policy viagem on public.pessoas    for all to anon using (viagem = public.codigo_viagem()) with check (viagem = public.codigo_viagem());
create policy viagem on public.despesas   for all to anon using (viagem = public.codigo_viagem()) with check (viagem = public.codigo_viagem());
create policy viagem on public.pagamentos for all to anon using (viagem = public.codigo_viagem()) with check (viagem = public.codigo_viagem());
create policy viagem on public.historico  for all to anon using (viagem = public.codigo_viagem()) with check (viagem = public.codigo_viagem());

grant select, insert, update, delete on public.pessoas, public.despesas, public.pagamentos, public.historico to anon;
grant usage, select on sequence public.historico_id_seq to anon;

-- Recibos (fotos e PDFs)
insert into storage.buckets (id, name, public) values ('recibos', 'recibos', true)
on conflict (id) do nothing;
drop policy if exists "recibos ler" on storage.objects;
drop policy if exists "recibos enviar" on storage.objects;
drop policy if exists "recibos apagar" on storage.objects;
create policy "recibos ler"    on storage.objects for select to anon using (bucket_id = 'recibos');
create policy "recibos enviar" on storage.objects for insert to anon with check (bucket_id = 'recibos');
create policy "recibos apagar" on storage.objects for delete to anon using (bucket_id = 'recibos');

-- Parcelas, categorias e fotos
alter table public.despesas add column if not exists parcelas int default 1;
alter table public.despesas add column if not exists vencimento date;
alter table public.despesas add column if not exists categoria text default '';
alter table public.pessoas  add column if not exists foto text default '';

-- Contas da casa
create table if not exists public.casa (
  viagem text not null,
  id text not null,
  tipo text not null,
  dados jsonb not null default '{}',
  atualizado_em timestamptz default now(),
  primary key (viagem, id)
);
alter table public.casa enable row level security;
drop policy if exists viagem on public.casa;
create policy viagem on public.casa for all to anon
  using (viagem = public.codigo_viagem()) with check (viagem = public.codigo_viagem());
grant select, insert, update, delete on public.casa to anon;


-- Convidados (acompanhamento de cartão por link)

create or replace function public.casa_convite(t text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cv record;
begin
  select viagem, dados into cv from casa where tipo = 'convite' and id = 'conv:' || t limit 1;
  if cv is null then return null; end if;
  return jsonb_build_object(
    'convite', cv.dados,
    'pessoas', (select dados->'pessoas' from casa where viagem = cv.viagem and id = 'cfg'),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'tipo', x.tipo, 'dados', x.dados)), '[]'::jsonb)
             from casa x where x.viagem = cv.viagem and (
               (x.tipo = 'cartao' and x.id = cv.dados->>'cartao') or
               (x.tipo in ('compra', 'gasto', 'conta') and x.dados->>'cartao' = cv.dados->>'cartao') or
               (x.tipo = 'pag' and x.id like 'pag:fat-' || (cv.dados->>'cartao') || ':%'))));
end $$;

create or replace function public.casa_convite_recebi(t text, mes text, recebido boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare cv record; pid text; d jsonb;
begin
  select viagem, dados into cv from casa where tipo = 'convite' and id = 'conv:' || t limit 1;
  if cv is null or mes !~ '^\d{4}-\d{2}$' then return false; end if;
  pid := 'pag:fat-' || (cv.dados->>'cartao') || ':' || mes;
  d := jsonb_build_object('recebido', recebido,
                          'recebido_em', case when recebido then now() end,
                          'recebido_por', cv.dados->>'nome');
  insert into casa (viagem, id, tipo, dados, atualizado_em) values (cv.viagem, pid, 'pag', d, now())
  on conflict (viagem, id) do update set dados = casa.dados || d, atualizado_em = now();
  return true;
end $$;

revoke all on function public.casa_convite(text) from public;
revoke all on function public.casa_convite_recebi(text, text, boolean) from public;
grant execute on function public.casa_convite(text) to anon;
grant execute on function public.casa_convite_recebi(text, text, boolean) to anon;

-- Contas da casa: convidado pode lançar uma compra no cartão compartilhado
-- (entra como "aguardando confirmação" até a casa aceitar). Não apaga nada que já existe.

create or replace function public.casa_convite_lancar(t text, descr text, valor numeric, n int, m1 text) returns boolean
language plpgsql security definer set search_path = public as $$
declare cv record;
begin
  select viagem, dados into cv from casa where tipo = 'convite' and id = 'conv:' || t limit 1;
  if cv is null or length(trim(coalesce(descr, ''))) not between 1 and 80
     or valor is null or valor <= 0 or valor > 100000 or n is null or n < 1 or n > 48
     or m1 !~ '^\d{4}-\d{2}$' then return false; end if;
  insert into casa (viagem, id, tipo, dados, atualizado_em) values (
    cv.viagem, 'cv-' || substr(md5(random()::text || clock_timestamp()::text), 1, 12), 'compra',
    jsonb_build_object('desc', trim(descr), 'valor', round(valor, 2), 'n', n, 'm1', m1,
                       'cartao', cv.dados->>'cartao', 'cat', 'Outros', 'pendente', true,
                       'criado_por', cv.dados->>'nome', 'criado_em', now()),
    now());
  return true;
end $$;

create or replace function public.casa_convite_cancelar(t text, cid text) returns boolean
language plpgsql security definer set search_path = public as $$
declare cv record;
begin
  select viagem, dados into cv from casa where tipo = 'convite' and id = 'conv:' || t limit 1;
  if cv is null then return false; end if;
  delete from casa where viagem = cv.viagem and id = cid and tipo = 'compra'
    and (dados->>'pendente')::boolean is true and dados->>'cartao' = cv.dados->>'cartao';
  return found;
end $$;

revoke all on function public.casa_convite_lancar(text, text, numeric, int, text) from public;
revoke all on function public.casa_convite_cancelar(text, text) from public;
grant execute on function public.casa_convite_lancar(text, text, numeric, int, text) to anon;
grant execute on function public.casa_convite_cancelar(text, text) to anon;

-- Contas da casa: login (liga cada conta às casas dela). Não apaga nada que já existe.
create table if not exists public.casa_membros (
  user_id uuid not null references auth.users(id) on delete cascade,
  viagem text not null,
  nome text,
  criado_em timestamptz default now(),
  primary key (user_id, viagem)
);
alter table public.casa_membros enable row level security;
drop policy if exists membro_proprio on public.casa_membros;
create policy membro_proprio on public.casa_membros for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.casa_membros to authenticated;

-- Contas da casa: notificações no celular. Não apaga nada que já existe.
create table if not exists public.casa_push (
  endpoint text primary key,
  viagem text not null,
  pessoa text,
  sub jsonb not null,
  criado_em timestamptz default now()
);
alter table public.casa_push enable row level security;
drop policy if exists push_da_casa on public.casa_push;
create policy push_da_casa on public.casa_push for all to anon, authenticated
  using (viagem = public.codigo_viagem()) with check (viagem = public.codigo_viagem());
grant select, insert, update, delete on public.casa_push to anon, authenticated;

-- Contas da casa: interessados no Premium (formulário do app). Só recebe; ninguém de fora consegue ler.
create table if not exists public.casa_interesse (
  id bigserial primary key,
  criado_em timestamptz default now(),
  viagem text, nome text not null, contato text not null,
  pagamento text, plano text, origem text
);
alter table public.casa_interesse enable row level security;
drop policy if exists interesse_insere on public.casa_interesse;
create policy interesse_insere on public.casa_interesse for insert to anon, authenticated
  with check (length(nome) between 1 and 80 and length(contato) between 6 and 120);
grant insert on public.casa_interesse to anon, authenticated;
grant usage, select on sequence public.casa_interesse_id_seq to anon, authenticated;

-- Contas da casa: avaliações e comentários. Só recebe; ninguém de fora consegue ler.
create table if not exists public.casa_feedback (
  id bigserial primary key,
  criado_em timestamptz default now(),
  viagem text, nota int not null check (nota between 1 and 5),
  comentario text, nome text, publico boolean default false, origem text
);
alter table public.casa_feedback enable row level security;
drop policy if exists feedback_insere on public.casa_feedback;
create policy feedback_insere on public.casa_feedback for insert to anon, authenticated
  with check (coalesce(length(comentario), 0) <= 600);
grant insert on public.casa_feedback to anon, authenticated;
grant usage, select on sequence public.casa_feedback_id_seq to anon, authenticated;

-- Contas da casa: o app pede o aviso ao banco, e o banco chama a função "avisos" por dentro.
create extension if not exists pg_net;
create or replace function public.casa_avisar(corpo jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if coalesce(corpo->>'modo', '') not in ('teste', 'evento', 'convite') then return; end if;
  perform net.http_post(
    url := 'https://xawhcmrtevihcedfwjrk.supabase.co/functions/v1/avisos',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inhhd2hjbXJ0ZXZpaGNlZGZ3anJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NzQ1MTQsImV4cCI6MjExMzA1MDUxNH0.tnItM9Kg7NS_jglMyIHZ486G_Zkkq_VfDWANc1UufFU'),
    body := corpo);
end $$;
revoke all on function public.casa_avisar(jsonb) from public;
grant execute on function public.casa_avisar(jsonb) to anon, authenticated;

create extension if not exists pg_cron;
select cron.unschedule('avisos-diarios') where exists (select 1 from cron.job where jobname = 'avisos-diarios');
-- Contas da casa · pagamentos pela InfinitePay
create table if not exists public.casa_pagamentos (
  order_nsu text primary key,
  viagem text not null,
  plano text not null,
  valor int not null,               -- em centavos
  status text not null default 'criado',
  link text, transaction_nsu text, slug text, recibo text, metodo text,
  ate date,
  criado_em timestamptz not null default now(),
  pago_em timestamptz
);
create index if not exists casa_pagamentos_viagem on public.casa_pagamentos (viagem);
alter table public.casa_pagamentos enable row level security;
drop policy if exists "admin vê pagamentos" on public.casa_pagamentos;
create policy "admin vê pagamentos" on public.casa_pagamentos for select to authenticated using (public.is_admin());

-- Recebe o aviso da InfinitePay (sem login) e repassa para a função "pagamento", que confere direto com a InfinitePay.
create or replace function public.casa_pago(jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare e jsonb := $1;
begin
  if coalesce(e->>'order_nsu', '') = '' or not exists (select 1 from casa_pagamentos where order_nsu = e->>'order_nsu' and status <> 'pago') then
    return jsonb_build_object('ok', true);
  end if;
  perform net.http_post(
    url := 'https://xawhcmrtevihcedfwjrk.supabase.co/functions/v1/pagamento',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inhhd2hjbXJ0ZXZpaGNlZGZ3anJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NzQ1MTQsImV4cCI6MjExMzA1MDUxNH0.tnItM9Kg7NS_jglMyIHZ486G_Zkkq_VfDWANc1UufFU'),
    body := jsonb_build_object('modo', 'confirmar', 'order_nsu', e->>'order_nsu', 'transaction_nsu', e->>'transaction_nsu',
      'slug', coalesce(e->>'invoice_slug', e->>'slug'), 'recibo', e->>'receipt_url', 'metodo', e->>'capture_method'));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.casa_pago(jsonb) from public;
grant execute on function public.casa_pago(jsonb) to anon, authenticated;

-- Painel: lista de pagamentos (só administradores)
create or replace function public.admin_pagamentos() returns setof public.casa_pagamentos
language sql security definer set search_path = public as $$
  select * from casa_pagamentos where public.is_admin() order by criado_em desc limit 300
$$;
grant execute on function public.admin_pagamentos() to authenticated;
-- Contas da casa · avaliações que a pessoa marcou como públicas, para a página de vendas
-- Mostra só nota, comentário, primeiro nome e data. Nunca o código da casa.
create or replace function public.casa_avaliacoes_publicas()
returns table (nota int, comentario text, nome text, criado_em timestamptz)
language sql security definer set search_path = public as $$
  select f.nota, f.comentario, split_part(coalesce(nullif(trim(f.nome), ''), 'Usuário'), ' ', 1), f.criado_em
  from casa_feedback f
  where f.publico = true and f.viagem <> 'demo' and coalesce(trim(f.comentario), '') <> ''
  order by f.nota desc, f.criado_em desc
  limit 12
$$;
revoke all on function public.casa_avaliacoes_publicas() from public;
grant execute on function public.casa_avaliacoes_publicas() to anon, authenticated;
