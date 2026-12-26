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

