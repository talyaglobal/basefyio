-- Run once in Dashboard > SQL editor. Each signed-in user sees and changes only their own todos.
create table if not exists todos (
  id bigint generated always as identity primary key,
  user_id text not null default (auth.uid())::text,
  title text not null,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

alter table todos enable row level security;

create policy "own todos" on todos
  for all to authenticated
  using (user_id = (auth.uid())::text)
  with check (user_id = (auth.uid())::text);
