-- Runs once, when the Postgres volume is created (docker-entrypoint-initdb.d).
create extension if not exists postgis;

create table if not exists positions (
    token        text        not null,
    ts           timestamptz not null,
    geom         geography(Point, 4326) not null,
    accuracy_m   real,
    speed_mps    real,
    battery      real,
    received_at  timestamptz not null default now(),
    primary key (token, ts)
);

create index if not exists positions_ts_idx on positions (ts);
