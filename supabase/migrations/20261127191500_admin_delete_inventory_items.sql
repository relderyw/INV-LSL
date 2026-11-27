drop policy if exists "carros_admin_delete" on public.carros;
create policy "carros_admin_delete" on public.carros
  for delete using (public.is_admin());

drop policy if exists "locais_admin_delete" on public.locais;
create policy "locais_admin_delete" on public.locais
  for delete using (public.is_admin());
