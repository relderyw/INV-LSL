create table if not exists public.usuarios (
  id uuid primary key references auth.users(id) on delete cascade,
  nome text not null,
  matricula text unique not null,
  perfil text not null check (perfil in ('coletor','admin')),
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table if not exists public.carros (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  modelo text,
  foto_url text,
  comprimento numeric(6,2),
  largura numeric(6,2),
  altura numeric(6,2),
  capacidade int not null check (capacidade between 1 and 45),
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

alter table public.carros
  add column if not exists modelo text;

create table if not exists public.registros_inventario (
  id uuid primary key,
  carro_id uuid not null references public.carros(id),
  usuario_id uuid not null references public.usuarios(id),
  usuario_nome text,
  quantidade int not null check (quantidade >= 1),
  local text not null,
  foto_ocorrencia_url text,
  observacao text,
  data_hora timestamptz not null,
  recebido_em timestamptz not null default now()
);

alter table public.registros_inventario
  add column if not exists usuario_nome text;

update public.registros_inventario r
set usuario_nome = u.nome
from public.usuarios u
where r.usuario_id = u.id and r.usuario_nome is null;

create index if not exists registros_carro_idx on public.registros_inventario(carro_id);
create index if not exists registros_usuario_idx on public.registros_inventario(usuario_id);
create index if not exists registros_data_idx on public.registros_inventario(data_hora);
create index if not exists registros_local_idx on public.registros_inventario(local);

create table if not exists public.locais (
  id uuid primary key default gen_random_uuid(),
  nome text unique not null,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

insert into public.locais (nome)
values ('PWT'), ('Pátio'), ('Doca')
on conflict (nome) do nothing;

alter table public.usuarios enable row level security;
alter table public.carros enable row level security;
alter table public.locais enable row level security;
alter table public.registros_inventario enable row level security;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.usuarios
    where id = auth.uid() and perfil = 'admin' and ativo
  );
$$;

create or replace function public.is_active()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.usuarios where id = auth.uid() and ativo
  );
$$;

create or replace function public.set_registro_usuario_nome()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select nome into new.usuario_nome
  from public.usuarios
  where id = new.usuario_id;

  if new.usuario_nome is null then
    raise exception 'Usuário inválido para registro.';
  end if;
  return new;
end;
$$;

drop trigger if exists registros_inventario_set_usuario_nome on public.registros_inventario;
create trigger registros_inventario_set_usuario_nome
  before insert or update of usuario_id on public.registros_inventario
  for each row execute function public.set_registro_usuario_nome();

drop policy if exists "usuarios_ver_proprio" on public.usuarios;
create policy "usuarios_ver_proprio" on public.usuarios
  for select using (id = auth.uid() or public.is_admin());
drop policy if exists "usuarios_admin_insert" on public.usuarios;
create policy "usuarios_admin_insert" on public.usuarios
  for insert with check (public.is_admin());
drop policy if exists "usuarios_admin_update" on public.usuarios;
create policy "usuarios_admin_update" on public.usuarios
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "carros_ativos_ver" on public.carros;
create policy "carros_ativos_ver" on public.carros
  for select using (ativo or public.is_admin());
drop policy if exists "carros_admin_insert" on public.carros;
create policy "carros_admin_insert" on public.carros
  for insert with check (public.is_admin());
drop policy if exists "carros_admin_update" on public.carros;
create policy "carros_admin_update" on public.carros
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "carros_admin_delete" on public.carros;
create policy "carros_admin_delete" on public.carros
  for delete using (public.is_admin());

drop policy if exists "locais_ativos_ver" on public.locais;
create policy "locais_ativos_ver" on public.locais
  for select using (ativo or public.is_admin());
drop policy if exists "locais_admin_insert" on public.locais;
create policy "locais_admin_insert" on public.locais
  for insert with check (public.is_admin());
drop policy if exists "locais_admin_update" on public.locais;
create policy "locais_admin_update" on public.locais
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "locais_admin_delete" on public.locais;
create policy "locais_admin_delete" on public.locais
  for delete using (public.is_admin());

drop policy if exists "registros_coletor_select" on public.registros_inventario;
drop policy if exists "registros_active_select" on public.registros_inventario;
create policy "registros_active_select" on public.registros_inventario
  for select using (public.is_active());
drop policy if exists "registros_coletor_insert" on public.registros_inventario;
create policy "registros_coletor_insert" on public.registros_inventario
  for insert with check (public.is_active() and usuario_id = auth.uid());
drop policy if exists "registros_admin_update" on public.registros_inventario;
create policy "registros_admin_update" on public.registros_inventario
  for update using (public.is_admin()) with check (public.is_admin());
drop policy if exists "registros_admin_delete" on public.registros_inventario;
create policy "registros_admin_delete" on public.registros_inventario
  for delete using (public.is_admin());

insert into storage.buckets (id, name, public)
values ('inventario-fotos', 'inventario-fotos', false)
on conflict (id) do update set public = false;

drop policy if exists "storage_admin_manage" on storage.objects;
create policy "storage_admin_manage" on storage.objects
  for all using (
    bucket_id = 'inventario-fotos' and public.is_admin()
  ) with check (
    bucket_id = 'inventario-fotos' and public.is_admin()
  );

drop policy if exists "storage_active_upload" on storage.objects;
create policy "storage_active_upload" on storage.objects
  for insert with check (
    bucket_id = 'inventario-fotos' and public.is_active()
  );

drop policy if exists "storage_active_read" on storage.objects;
create policy "storage_active_read" on storage.objects
  for select using (
    bucket_id = 'inventario-fotos' and public.is_active()
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'registros_inventario'
    ) then
    alter publication supabase_realtime add table public.registros_inventario;
  end if;
end $$;
