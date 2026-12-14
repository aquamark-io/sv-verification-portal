-- Secure Vendor portal tables (sv_ prefix), the same shape as the Secure Funder portal's sf_ tables.
-- Shared tables (portal_admins, portal_settings, portal_member_login_codes, member_checkins, portal_job_runs,
-- portal_admin_audit) take program = 'vendor'.
-- Differences from sf_users: a charter flag, and the deadline counts from January 1, 2027 for charter members
-- (everyone who joins in 2026).
-- sv_members / sv_verifications (the old portal-less Secure Vendor tables) are left as they are.

create table public.sv_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text,
  company_name text not null,
  logo_url text,
  certification_status text not null default 'applied'
    check (certification_status in ('applied','verification','payment','under_review','certified','declined')),
  notes text,
  enrolled_at timestamptz default now(),
  verified_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  submitted boolean default false,
  submitted_at timestamptz,
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','paid')),
  member_number text unique,
  program_partner text,
  extension_days integer not null default 0,
  closed_at timestamptz,
  charter boolean not null default false,
  deadline date generated always as (
    (case when charter then date '2027-01-01' else (enrolled_at at time zone 'UTC')::date end) + 90 + extension_days
  ) stored,
  checkins_paused boolean not null default false,
  stripe_customer_id text,
  stripe_subscription_id text,
  payment_plan text check (payment_plan is null or payment_plan in ('annual','monthly')),
  installments integer check (installments is null or installments in (3,6,9,12)),
  fee_tier text,
  plan_started_at timestamptz,
  plan_year_ends_at timestamptz,
  renewal_cancelled_at timestamptz,
  renewal_cycle_date date,
  renewal_response text check (renewal_response is null or renewal_response in ('no_changes','changes','cancel')),
  renewal_details jsonb,
  renewal_responded_at timestamptz,
  renewal_processed_for date,
  renewal_unpaid_notified_for date,
  extension_granted_at timestamptz,
  extension_granted_by text
);

create table public.sv_verification_sections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.sv_users(id) on delete cascade,
  section_key text not null,
  status text not null default 'incomplete' check (status in ('incomplete','complete')),
  responses jsonb default '{}'::jsonb,
  admin_notes text,
  updated_at timestamptz default now(),
  cleared_at timestamptz,
  review_notes jsonb not null default '{}'::jsonb,
  review_feedback text,
  unique (user_id, section_key)
);
create index idx_sv_sections_user on public.sv_verification_sections (user_id);

create table public.sv_uploads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.sv_users(id) on delete cascade,
  section_key text not null,
  field_key text not null,
  file_name text not null,
  file_path text not null,
  file_size integer,
  mime_type text,
  link_url text,
  uploaded_at timestamptz default now(),
  company_name text
);
create index idx_sv_uploads_user on public.sv_uploads (user_id);
create index idx_sv_uploads_section on public.sv_uploads (user_id, section_key);

create table public.sv_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.sv_users(id) on delete cascade,
  company_name text,
  round integer default 1,
  status text default 'drafting' check (status in ('drafting','ready','error','finalized')),
  rubric_version text,
  model text,
  findings jsonb,
  reviewer_notes text,
  submitted_email text,
  error text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  draft_pdf_path text,
  finalized_at timestamptz,
  final_pdf_path text,
  sent_at timestamptz,
  sent_status text
);
create index sv_reviews_user_idx on public.sv_reviews (user_id, created_at desc);

-- Only the portal's service key reads and writes these (no policies, as for sf_).
alter table public.sv_users enable row level security;
alter table public.sv_verification_sections enable row level security;
alter table public.sv_uploads enable row level security;
alter table public.sv_reviews enable row level security;

-- Triggers (same as sf_)
create or replace function public.sv_generate_member_number() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $$
declare candidate text; already_taken boolean;
begin
  if NEW.member_number is null then
    loop
      candidate := 'SVC-' || lpad(floor(random() * 100000)::text, 5, '0');
      select exists(select 1 from sv_users where member_number = candidate) into already_taken;
      exit when not already_taken;
    end loop;
    NEW.member_number := candidate;
  end if;
  return NEW;
end; $$;
create trigger trg_sv_member_number before insert on public.sv_users for each row execute function public.sv_generate_member_number();

create or replace function public.sv_create_user_sections() returns trigger
language plpgsql set search_path to 'public' as $$
begin
  insert into sv_verification_sections (user_id, section_key) values
    (new.id, 'registration'), (new.id, 'mfa_email'), (new.id, 'mfa_sor'),
    (new.id, 'screen_lock'), (new.id, 'offboarding'), (new.id, 'download_safeguards')
  on conflict (user_id, section_key) do nothing;
  return new;
end; $$;
create trigger trg_sv_create_user_sections after insert on public.sv_users for each row execute function public.sv_create_user_sections();

create trigger trg_sv_users_updated before update on public.sv_users for each row execute function public.update_timestamp();
create trigger trg_sv_sections_updated before update on public.sv_verification_sections for each row execute function public.update_timestamp();

create or replace function public.sv_reviews_touch() returns trigger
language plpgsql set search_path to '' as $$ begin new.updated_at := now(); return new; end; $$;
create trigger sv_reviews_touch before update on public.sv_reviews for each row execute function public.sv_reviews_touch();

create or replace function public.sv_uploads_set_company_name() returns trigger
language plpgsql set search_path to '' as $$
begin select company_name into new.company_name from public.sv_users where id = new.user_id; return new; end $$;
create trigger sv_uploads_company_name before insert or update on public.sv_uploads for each row execute function public.sv_uploads_set_company_name();

create or replace function public.sv_users_sync_upload_company_name() returns trigger
language plpgsql set search_path to '' as $$
begin update public.sv_uploads set company_name = new.company_name where user_id = new.id; return new; end $$;
create trigger sv_users_upload_company_name after update on public.sv_users for each row execute function public.sv_users_sync_upload_company_name();

-- Shared tables: allow program = 'vendor'
alter table public.member_checkins drop constraint member_checkins_program_check,
  add constraint member_checkins_program_check check (program in ('broker','funder','vendor'));
alter table public.portal_admin_audit drop constraint portal_admin_audit_program_check,
  add constraint portal_admin_audit_program_check check (program in ('broker','funder','vendor'));
alter table public.portal_settings drop constraint portal_settings_program_check,
  add constraint portal_settings_program_check check (program in ('broker','funder','vendor'));
alter table public.portal_job_runs drop constraint portal_job_runs_program_check,
  add constraint portal_job_runs_program_check check (program in ('broker','funder','vendor'));
alter table public.portal_member_login_codes drop constraint portal_member_login_codes_program_check,
  add constraint portal_member_login_codes_program_check check (program in ('broker','funder','vendor'));

-- Private bucket for member uploads (reports, badges, evidence)
insert into storage.buckets (id, name, public) values ('sv-verification-uploads', 'sv-verification-uploads', false)
on conflict (id) do nothing;
