insert into storage.buckets (id, name, public)
values ('coloring-pages', 'coloring-pages', false)
on conflict (id) do update set public = false;
