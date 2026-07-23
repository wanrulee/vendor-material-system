alter table if exists public.material_history
  drop constraint if exists material_history_material_id_fkey;

alter table public.material_history
  alter column material_id drop not null;
