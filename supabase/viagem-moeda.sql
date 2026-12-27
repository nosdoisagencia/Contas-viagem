-- jirau viagem: guarda a moeda original de cada despesa (rodar uma vez no SQL Editor do Supabase)
alter table public.despesas add column if not exists moeda text;
alter table public.despesas add column if not exists valor_orig numeric;
alter table public.despesas add column if not exists cambio numeric;
