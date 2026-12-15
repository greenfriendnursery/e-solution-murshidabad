-- E solution — Supabase setup (run once in Supabase Dashboard -> SQL Editor)
-- Tables: plans, profiles, payment_requests, tenders, settings
-- Security: Row Level Security + security-definer RPCs. All tender data is
-- readable only by active subscribers (and admins).

create extension if not exists pgcrypto;

-- ---------- tables ----------
create table if not exists public.plans (
  id bigserial primary key,
  code text unique not null,
  name text not null,
  name_bn text not null,
  duration_days integer not null check (duration_days > 0),
  price_inr integer not null check (price_inr >= 0),
  badge text,
  description text,
  features_json jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  company_name text,
  phone text,
  email text,
  role text not null default 'customer' check (role in ('customer', 'admin')),
  plan_id bigint references public.plans(id) on delete set null,
  subscription_status text not null default 'pending'
    check (subscription_status in ('pending', 'active', 'expired', 'suspended')),
  subscription_start timestamptz,
  subscription_end timestamptz,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.payment_requests (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  plan_id bigint not null references public.plans(id),
  amount_inr integer not null,
  utr_number text not null,
  payment_method text,
  notes text,
  screenshot_path text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  admin_note text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null
);

create table if not exists public.tenders (
  id text primary key,
  title text not null,
  ref_no text,
  org text,
  type text not null default 'department'
    check (type in ('block', 'municipality', 'department')),
  location text,
  district text,
  category text,
  value numeric,
  publish_date timestamptz,
  closing_date timestamptz not null,
  opening_date timestamptz,
  source_url text,
  pdf_url text,
  summary text,
  auto boolean not null default false,
  demo boolean not null default false,
  added_at date,
  extended boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists tenders_closing_idx on public.tenders (closing_date);
create index if not exists tenders_district_idx on public.tenders (district);

create table if not exists public.settings (
  key text primary key,
  value text not null
);

-- ---------- safety helpers ----------
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;

create or replace function public.is_active_subscriber()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and (
        p.role = 'admin'
        or (
          p.subscription_status = 'active'
          and p.subscription_end is not null
          and p.subscription_end > now()
        )
      )
  );
$$;

-- ---------- new auth user -> profile ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_plan bigint;
  v_name text;
begin
  v_name := coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(coalesce(new.email, 'user'), '@', 1));
  begin
    if nullif(new.raw_user_meta_data->>'plan_id', '') is not null then
      select id into v_plan from public.plans
      where id = (new.raw_user_meta_data->>'plan_id')::bigint and is_active = true;
    end if;
  exception when others then
    v_plan := null;
  end;

  insert into public.profiles (id, name, company_name, phone, email, role, subscription_status, plan_id)
  values (
    new.id,
    v_name,
    nullif(trim(new.raw_user_meta_data->>'company_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'phone'), ''),
    new.email,
    'customer',
    'pending',
    v_plan
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- customer RPC: submit UPI payment request ----------
create or replace function public.submit_payment_request(
  p_plan_id bigint,
  p_utr text,
  p_method text default '',
  p_notes text default '',
  p_screenshot_path text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_plan public.plans;
  v_req public.payment_requests;
  v_utr text := trim(coalesce(p_utr, ''));
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED'; end if;
  if not exists (select 1 from public.profiles where id = v_uid) then raise exception 'PROFILE_MISSING'; end if;

  select * into v_plan from public.plans where id = p_plan_id and is_active = true;
  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  if v_utr = '' then raise exception 'UTR_REQUIRED'; end if;

  if exists (
    select 1 from public.payment_requests
    where upper(trim(utr_number)) = upper(v_utr) and status = 'pending'
  ) then
    raise exception 'UTR_PENDING';
  end if;

  insert into public.payment_requests
    (user_id, plan_id, amount_inr, utr_number, payment_method, notes, screenshot_path)
  values
    (v_uid, v_plan.id, v_plan.price_inr, v_utr,
     nullif(trim(coalesce(p_method, '')), ''),
     nullif(trim(coalesce(p_notes, '')), ''),
     nullif(trim(coalesce(p_screenshot_path, '')), ''))
  returning * into v_req;

  update public.profiles
  set plan_id = v_plan.id
  where id = v_uid and subscription_status <> 'active';

  return jsonb_build_object(
    'ok', true,
    'request_id', v_req.id,
    'message', 'পেমেন্ট তথ্য জমা হয়েছে। অ্যাডমিন যাচাই করলেই সাবস্ক্রিপশন সক্রিয় হবে।'
  );
end;
$$;

-- ---------- admin RPC: approve / reject a payment ----------
create or replace function public.admin_review_payment(
  p_request_id bigint,
  p_decision text,
  p_note text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_req public.payment_requests;
  v_plan public.plans;
  v_prof public.profiles;
  v_now timestamptz := now();
  v_start timestamptz;
  v_sub_start timestamptz;
  v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'ADMIN_ONLY'; end if;
  if p_decision not in ('approved', 'rejected') then raise exception 'BAD_DECISION'; end if;

  select * into v_req from public.payment_requests where id = p_request_id for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if v_req.status <> 'pending' then raise exception 'ALREADY_REVIEWED'; end if;

  if p_decision = 'approved' then
    select * into v_plan from public.plans where id = v_req.plan_id;
    if not found then raise exception 'PLAN_NOT_FOUND'; end if;
    select * into v_prof from public.profiles where id = v_req.user_id for update;
    if not found then raise exception 'CUSTOMER_NOT_FOUND'; end if;

    if v_prof.subscription_status = 'active' and v_prof.subscription_end is not null and v_prof.subscription_end > v_now then
      v_start := v_prof.subscription_end;
      v_sub_start := coalesce(v_prof.subscription_start, v_now);
    else
      v_start := v_now;
      v_sub_start := v_now;
    end if;
    v_end := v_start + make_interval(days => v_plan.duration_days);

    update public.profiles
    set subscription_status = 'active',
        plan_id = v_plan.id,
        subscription_start = v_sub_start,
        subscription_end = v_end
    where id = v_prof.id;

    update public.payment_requests
    set status = 'approved',
        admin_note = nullif(trim(coalesce(p_note, '')), ''),
        reviewed_at = v_now,
        reviewed_by = auth.uid()
    where id = v_req.id;

    return jsonb_build_object('ok', true, 'message', 'পেমেন্ট অনুমোদিত — সাবস্ক্রিপশন সক্রিয় হয়েছে।');
  else
    update public.payment_requests
    set status = 'rejected',
        admin_note = nullif(trim(coalesce(p_note, '')), ''),
        reviewed_at = v_now,
        reviewed_by = auth.uid()
    where id = v_req.id;

    return jsonb_build_object('ok', true, 'message', 'পেমেন্ট অনুরোধ বাতিল করা হয়েছে।');
  end if;
end;
$$;

-- ---------- admin RPC: manage a customer's subscription ----------
create or replace function public.admin_set_subscription(
  p_user_id uuid,
  p_action text,
  p_plan_id bigint default null,
  p_days integer default null,
  p_note text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_prof public.profiles;
  v_plan public.plans;
  v_now timestamptz := now();
  v_days integer;
  v_start timestamptz;
  v_sub_start timestamptz;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not public.is_admin() then raise exception 'ADMIN_ONLY'; end if;
  select * into v_prof from public.profiles where id = p_user_id for update;
  if not found then raise exception 'CUSTOMER_NOT_FOUND'; end if;

  if p_action = 'activate' then
    select * into v_plan from public.plans
    where id = coalesce(p_plan_id, v_prof.plan_id);
    if not found then raise exception 'PLAN_REQUIRED'; end if;
    v_days := coalesce(nullif(p_days, 0), v_plan.duration_days);
    if v_days is null or v_days < 1 then raise exception 'PLAN_REQUIRED'; end if;

    if v_prof.subscription_status = 'active' and v_prof.subscription_end is not null and v_prof.subscription_end > v_now then
      v_start := v_prof.subscription_end;
      v_sub_start := coalesce(v_prof.subscription_start, v_now);
    else
      v_start := v_now;
      v_sub_start := v_now;
    end if;

    update public.profiles
    set subscription_status = 'active',
        plan_id = v_plan.id,
        subscription_start = v_sub_start,
        subscription_end = v_start + make_interval(days => v_days),
        notes = coalesce(v_note, notes)
    where id = v_prof.id;

    return jsonb_build_object('ok', true, 'message', 'সাবস্ক্রিপশন সক্রিয় করা হয়েছে।');

  elsif p_action = 'suspend' then
    update public.profiles
    set subscription_status = 'suspended', notes = coalesce(v_note, notes)
    where id = v_prof.id;
    return jsonb_build_object('ok', true, 'message', 'সাবস্ক্রিপশন সাসপেন্ড করা হয়েছে।');

  elsif p_action = 'expire' then
    update public.profiles
    set subscription_status = 'expired', subscription_end = v_now, notes = coalesce(v_note, notes)
    where id = v_prof.id;
    return jsonb_build_object('ok', true, 'message', 'সাবস্ক্রিপশন শেষ করা হয়েছে।');

  elsif p_action = 'pending' then
    update public.profiles
    set subscription_status = 'pending', subscription_start = null, subscription_end = null,
        notes = coalesce(v_note, notes)
    where id = v_prof.id;
    return jsonb_build_object('ok', true, 'message', 'কাস্টমার আবার পেন্ডিং অবস্থায় গেছে।');

  elsif p_action = 'note' then
    update public.profiles set notes = coalesce(v_note, notes) where id = v_prof.id;
    return jsonb_build_object('ok', true, 'message', 'নোট সেভ হয়েছে।');
  end if;

  raise exception 'BAD_ACTION';
end;
$$;

-- ---------- admin RPC: edit a plan ----------
create or replace function public.admin_update_plan(
  p_id bigint,
  p_name_bn text,
  p_price_inr integer,
  p_duration_days integer,
  p_badge text default '',
  p_description text default '',
  p_features jsonb default '[]'::jsonb,
  p_is_active boolean default true
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_plan public.plans;
begin
  if not public.is_admin() then raise exception 'ADMIN_ONLY'; end if;
  if coalesce(trim(p_name_bn), '') = '' then raise exception 'PLAN_REQUIRED'; end if;
  if p_price_inr is null or p_price_inr < 0 then raise exception 'PLAN_REQUIRED'; end if;
  if p_duration_days is null or p_duration_days < 1 then raise exception 'PLAN_REQUIRED'; end if;

  update public.plans
  set name_bn = trim(p_name_bn),
      price_inr = p_price_inr,
      duration_days = p_duration_days,
      badge = nullif(trim(coalesce(p_badge, '')), ''),
      description = nullif(trim(coalesce(p_description, '')), ''),
      features_json = coalesce(p_features, '[]'::jsonb),
      is_active = coalesce(p_is_active, true)
  where id = p_id
  returning * into v_plan;

  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  return jsonb_build_object('ok', true, 'message', 'প্ল্যান সেভ হয়েছে।');
end;
$$;

-- ---------- admin RPC: edit settings (UPI etc.) ----------
create or replace function public.admin_update_settings(p_settings jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_key text;
  v_val text;
begin
  if not public.is_admin() then raise exception 'ADMIN_ONLY'; end if;
  if p_settings is null then return jsonb_build_object('ok', true, 'message', 'কিছু বদলায়নি।'); end if;

  for v_key, v_val in select key, value from jsonb_each_text(p_settings) loop
    if v_key = any (array[
      'app_name', 'app_subtitle', 'support_phone', 'support_email',
      'admin_upi_id', 'admin_upi_name', 'payment_instructions'
    ]) then
      insert into public.settings (key, value)
      values (v_key, coalesce(v_val, ''))
      on conflict (key) do update set value = excluded.value;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'message', 'সেটিংস সেভ হয়েছে।');
end;
$$;

-- ---------- permissions ----------
revoke all on public.plans, public.profiles, public.payment_requests, public.tenders, public.settings from anon, authenticated;
grant select on public.plans, public.settings to anon, authenticated;
grant select on public.profiles, public.payment_requests, public.tenders to authenticated;
grant all on public.plans, public.profiles, public.payment_requests, public.tenders, public.settings to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

revoke all on function public.is_admin() from public;
revoke all on function public.is_active_subscriber() from public;
revoke all on function public.handle_new_user() from public;
revoke all on function public.submit_payment_request(bigint, text, text, text, text) from public;
revoke all on function public.admin_review_payment(bigint, text, text) from public;
revoke all on function public.admin_set_subscription(uuid, text, bigint, integer, text) from public;
revoke all on function public.admin_update_plan(bigint, text, integer, integer, text, text, jsonb, boolean) from public;
revoke all on function public.admin_update_settings(jsonb) from public;

grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_active_subscriber() to authenticated;
grant execute on function public.submit_payment_request(bigint, text, text, text, text) to authenticated;
grant execute on function public.admin_review_payment(bigint, text, text) to authenticated;
grant execute on function public.admin_set_subscription(uuid, text, bigint, integer, text) to authenticated;
grant execute on function public.admin_update_plan(bigint, text, integer, integer, text, text, jsonb, boolean) to authenticated;
grant execute on function public.admin_update_settings(jsonb) to authenticated;

-- ---------- row level security ----------
alter table public.plans enable row level security;
alter table public.profiles enable row level security;
alter table public.payment_requests enable row level security;
alter table public.tenders enable row level security;
alter table public.settings enable row level security;

drop policy if exists "plans_public_read" on public.plans;
create policy "plans_public_read" on public.plans
  for select to anon, authenticated using (true);

drop policy if exists "settings_public_read" on public.settings;
create policy "settings_public_read" on public.settings
  for select to anon, authenticated using (true);

drop policy if exists "profiles_read_own_or_admin" on public.profiles;
create policy "profiles_read_own_or_admin" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());

drop policy if exists "payments_read_own_or_admin" on public.payment_requests;
create policy "payments_read_own_or_admin" on public.payment_requests
  for select to authenticated using (user_id = auth.uid() or public.is_admin());

drop policy if exists "tenders_active_subscriber_read" on public.tenders;
create policy "tenders_active_subscriber_read" on public.tenders
  for select to authenticated using (public.is_active_subscriber());

-- ---------- private screenshot bucket ----------
insert into storage.buckets (id, name, public)
values ('payment-screenshots', 'payment-screenshots', false)
on conflict (id) do nothing;

drop policy if exists "payment_shot_upload_own" on storage.objects;
create policy "payment_shot_upload_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'payment-screenshots'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "payment_shot_read_own_or_admin" on storage.objects;
create policy "payment_shot_read_own_or_admin" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'payment-screenshots'
    and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin())
  );

-- ---------- seed plans + settings ----------
insert into public.plans (code, name, name_bn, duration_days, price_inr, badge, description, features_json, is_active, sort_order)
values
  (
    'monthly', 'Monthly Pro', 'মাসিক প্রো প্ল্যান', 30, 499, 'জনপ্রিয় শুরু',
    '১ মাসের জন্য ২১টি জেলার সব টেন্ডার, ফিল্টার ও আপডেট।',
    '["২১টি জেলার ব্লক, পৌরসভা ও দপ্তরের সব টেন্ডার","নতুন টেন্ডার সবচেয়ে আগে দেখা","সব ফিল্টার ও সার্চ","মোবাইলে PWA হিসেবে ব্যবহার"]'::jsonb,
    true, 1
  ),
  (
    'quarterly', 'Quarterly Business', '৩ মাসের বিজনেস প্ল্যান', 90, 1299, 'সবচেয়ে জনপ্রিয়',
    '৩ মাসের সম্পূর্ণ অ্যাক্সেস + অগ্রাধিকার সাপোর্ট।',
    '["Monthly প্ল্যানের সব সুবিধা","৩ মাসের জন্য সাশ্রয়ী সাবস্ক্রিপশন","সব জেলার নতুন টেন্ডার আপডেট","অগ্রাধিকার সাপোর্ট"]'::jsonb,
    true, 2
  ),
  (
    'yearly', 'Yearly Enterprise', 'বার্ষিক এন্টারপ্রাইজ প্ল্যান', 365, 3999, 'সর্বোচ্চ সাশ্রয়',
    'সারা বছরের জন্য ঠিকাদার ও ফার্মের পূর্ণাঙ্গ ডিজিটাল টেন্ডার সলিউশন।',
    '["সারা বছর ২১ জেলার পূর্ণাঙ্গ টেন্ডার অ্যাক্সেস","সমস্ত ফিল্টার ও অটো আপডেট","সর্বোচ্চ ৩৩% সাশ্রয়","অগ্রাধিকার সাপোর্ট"]'::jsonb,
    true, 3
  )
on conflict (code) do nothing;

insert into public.settings (key, value)
values
  ('app_name', 'E solution.in'),
  ('app_subtitle', 'পশ্চিমবঙ্গের ২১ জেলার টেন্ডার'),
  ('support_phone', '+91 8918962894'),
  ('support_email', ''),
  ('admin_upi_id', 'yourupi@okaxis'),
  ('admin_upi_name', 'E solution.in'),
  ('payment_instructions', 'নিচের UPI ID-তে পেমেন্ট করে UTR / Transaction ID এবং স্ক্রিনশট সাবমিট করুন। অ্যাডমিন যাচাই করে দ্রুত আপনার অ্যাকাউন্ট সক্রিয় করে দেবেন।')
on conflict (key) do nothing;

-- After you register your own account in the app, make it admin by running:
-- update public.profiles set role = 'admin', subscription_status = 'active'
-- where email = 'YOUR_EMAIL_HERE';
