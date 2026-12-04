-- Rifasta review data. Idempotent: safe to paste into the Supabase SQL editor more than once.

create table if not exists public.places (
  place_id        text primary key,
  name            text not null,
  category        text,
  address         text,
  lat             double precision,
  lng             double precision,
  distance_m      double precision,
  rating          double precision,
  review_count    int,
  maps_url        text,
  image_url       text,
  road_name       text,
  road_type       text,
  road_distance_m double precision,
  road_lat        double precision,
  road_lng        double precision,
  pano_id         text,
  pano_lat        double precision,
  pano_lng        double precision,
  pano_heading    double precision,
  pano_date       text,
  updated_at      timestamptz not null default now()
);

create table if not exists public.picks (
  review_id   text primary key,
  place_id    text not null references public.places(place_id) on delete cascade,
  stars       int,
  quote       text,
  hook        text,
  funny       int,
  review_date date,
  rank        int
);
create index if not exists picks_place_id_idx on public.picks(place_id);

create table if not exists public.routes (
  id          text primary key,
  origin      jsonb,
  destination jsonb,
  geometry    jsonb,
  pois        jsonb,
  meta        jsonb,
  updated_at  timestamptz not null default now()
);

-- Public read only. No insert/update/delete policy: writes need the service role key (bypasses RLS).
alter table public.places enable row level security;
alter table public.picks  enable row level security;
alter table public.routes enable row level security;

drop policy if exists "public read places" on public.places;
create policy "public read places" on public.places for select to anon, authenticated using (true);
drop policy if exists "public read picks" on public.picks;
create policy "public read picks" on public.picks for select to anon, authenticated using (true);
drop policy if exists "public read routes" on public.routes;
create policy "public read routes" on public.routes for select to anon, authenticated using (true);

grant select on public.places, public.picks, public.routes to anon, authenticated;

-- Each place with its picks as a jsonb array ordered by rank.
-- security_invoker: the view obeys the caller's RLS instead of the owner's.
create or replace view public.places_with_picks with (security_invoker = true) as
select p.*,
       coalesce((
         select jsonb_agg(jsonb_build_object(
                  'review_id', k.review_id, 'stars', k.stars, 'quote', k.quote, 'hook', k.hook,
                  'funny', k.funny, 'review_date', k.review_date, 'rank', k.rank) order by k.rank)
         from public.picks k where k.place_id = p.place_id), '[]'::jsonb) as picks
from public.places p;

grant select on public.places_with_picks to anon, authenticated;
