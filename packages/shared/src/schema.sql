-- KataJam relational schema (PostgreSQL 17; PGlite in local-lite mode). Shared by the hexagonal
-- core and the layered control: the data model is not the variable this kata measures.
-- Every aggregate root has `version` for optimistic concurrency; `seq` columns give the stable
-- creation order the spec requires for ties (domain.md §9.2).

create table if not exists users (
  id text primary key,
  seq bigserial unique,
  handle text not null unique,
  role text not null check (role in ('organizer', 'participant', 'judge')),
  -- CS2: staff or guest for judges, null for other roles
  judge_type text check (judge_type in ('staff', 'guest')),
  -- CS5: a deleted profile keeps its id; handle holds the pseudonym deleted-<8 hex>
  deleted boolean not null default false
);

create table if not exists jams (
  id text primary key,
  seq bigserial unique,
  slug text not null unique,
  title text not null,
  owner_id text not null references users (id),
  phase text not null,
  theme text not null,
  time_zone text not null,
  max_team_size int not null,
  ai_policy text not null,
  grace_minutes int not null,
  min_ratings int not null,
  judge_weight int not null,
  -- CS2: judge_weight is the staff weight; guests weigh judge_weight_guest
  judge_weight_guest int not null default 3,
  -- CS1: the aiUsageCriterion as declared (null when absent); ai-usage itself is in jam_criteria
  ai_usage_enabled boolean,
  ai_usage_weight int,
  starts_at timestamptz not null,
  submission_deadline timestamptz not null,
  judging_ends_at timestamptz not null,
  -- CS4: applied deadline extensions, oldest first: [{ extendBy, reason, at }]
  extensions jsonb not null default '[]',
  last_transition_at timestamptz,
  created_at timestamptz not null,
  version int not null default 1
);

create table if not exists jam_criteria (
  jam_id text not null references jams (id) on delete cascade,
  position int not null,
  key text not null,
  name text not null,
  weight int not null,
  primary key (jam_id, key)
);

create table if not exists teams (
  id text primary key,
  seq bigserial unique,
  jam_id text not null references jams (id),
  name text not null,
  captain_id text references users (id),
  created_at timestamptz not null,
  version int not null default 1
);
create unique index if not exists teams_name_per_jam on teams (jam_id, lower(name));

create table if not exists memberships (
  seq bigserial primary key,
  team_id text not null references teams (id),
  jam_id text not null references jams (id),
  participant_id text not null references users (id),
  joined_at timestamptz not null,
  active boolean not null default true
);
create unique index if not exists one_active_team_per_jam on memberships (jam_id, participant_id) where active;

create table if not exists submissions (
  id text primary key,
  seq bigserial unique,
  jam_id text not null references jams (id),
  team_id text not null unique references teams (id),
  title text not null,
  description text not null,
  build_url text not null,
  source_url text not null,
  ai_used boolean not null,
  ai_tools jsonb not null,
  ai_notes text,
  version int not null,
  late boolean not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create table if not exists submission_revisions (
  submission_id text not null references submissions (id),
  version int not null,
  title text not null,
  build_url text not null,
  late boolean not null,
  at timestamptz not null,
  primary key (submission_id, version)
);

create table if not exists ballots (
  submission_id text not null references submissions (id),
  rater_id text not null references users (id),
  rater_role text not null,
  weight int not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  -- optimistic version of the hexagonal Ballot aggregate (the control leaves it at 1)
  version int not null default 1,
  primary key (submission_id, rater_id)
);
-- data directories created before the ballot version existed
alter table ballots add column if not exists version int not null default 1;

create table if not exists ballot_scores (
  submission_id text not null,
  rater_id text not null,
  criterion text not null,
  score int not null check (score between 1 and 5),
  primary key (submission_id, rater_id, criterion),
  foreign key (submission_id, rater_id) references ballots (submission_id, rater_id) on delete cascade
);

create table if not exists conflicts (
  id text primary key,
  submission_id text not null references submissions (id),
  rater_id text not null references users (id),
  reason text,
  created_at timestamptz not null,
  unique (submission_id, rater_id)
);

create table if not exists result_sheets (
  jam_id text primary key references jams (id),
  published_at timestamptz not null,
  entries jsonb not null
);

-- CS3: webhook subscriptions; the secret is kept to sign deliveries (shown once to the owner)
create table if not exists webhooks (
  seq bigserial unique,
  id text primary key,
  jam_id text not null references jams (id),
  jam_slug text not null,
  url text not null,
  event_types jsonb not null,
  secret text not null,
  created_at timestamptz not null
);
create index if not exists webhooks_jam on webhooks (jam_slug);

-- CS3: signed deliveries saved in a transaction (the emitting one in the control, the one that marks
-- the event dispatched in the hexagonal core), then sent with exponential backoff (captured, never sent, in test mode)
create table if not exists webhook_deliveries (
  seq bigserial primary key,
  webhook_id text not null references webhooks (id),
  url text not null,
  headers jsonb not null,
  body text not null,
  at text not null,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now()
);

-- the sender looks them up by webhook; finished ones are removed like the delivered events
alter table webhook_deliveries add column if not exists recorded_at timestamptz not null default now();
create index if not exists webhook_deliveries_pending on webhook_deliveries (webhook_id, seq)
  where status = 'pending';
create index if not exists webhook_deliveries_done on webhook_deliveries (recorded_at)
  where status <> 'pending';

create table if not exists outbox (
  seq bigserial primary key,
  event jsonb not null,
  dispatched boolean not null default false
);
create index if not exists outbox_pending on outbox (seq) where not dispatched;
-- retention: delivered events are removed once they are this old
alter table outbox add column if not exists recorded_at timestamptz not null default now();
create index if not exists outbox_recorded on outbox (recorded_at);

create table if not exists idempotency_keys (
  scope text primary key,
  hash text not null,
  response jsonb not null,
  created_ms bigint not null
);
