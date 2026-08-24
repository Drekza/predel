-- 0011 | ФАЗА 2, шаг 1: триггер расчёта очков подхода (спека 2.2).
--
-- Формула:
--   e1RM     = weight × (1 + reps / 30)                    -- Эпли
--   e1RM_ref = MAX(e1RM) по (профиль, упражнение) за окно, включая текущий подход
--   RI       = weight / e1RM_ref
--   score    = reps × RI^n × k_effort × множитель; при RI < отсечки — 0
--
-- Все константы читаются из game_config (ri_exponent, ri_cutoff,
-- score_multiplier, k_effort, e1rm_ref_window_days), а не зашиты в код —
-- ровно как требует раздел 13 спеки. На случай пустой таблицы у каждой
-- есть дефолт, совпадающий с сидом.
--
-- Правила, зафиксированные ещё в фазе 1 и соблюдаемые здесь:
--   1. Строки kind = 'cardio' триггер ПРОПУСКАЕТ: у кардио нет ни веса,
--      ни повторов, ни RIR — игровые колонки остаются null навсегда
--      (см. шапку ..._sessions_sets.sql и ключ game_config.cardio_gives_score).
--   2. Очки записываются в строку при вставке и НЕ пересчитываются задним
--      числом: новый рекорд не переписывает историю (спека 2.3). Единственное
--      исключение — правка самой строки (опечатка в весе/повторах): её очки
--      пересчитываются, иначе опечатка застыла бы в score навсегда.
--
-- Порядок BEFORE-триггеров — алфавитный по имени: sets_set_kind ('k') идёт
-- раньше sets_set_score ('s'), поэтому здесь new.kind уже проставлен из
-- справочника упражнений. При переименовании триггеров это сломается — не надо.

create or replace function public.set_set_score()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile uuid;
  v_window int;
  v_exponent numeric;
  v_cutoff numeric;
  v_multiplier numeric;
  v_k_effort jsonb;
  v_k numeric;
  v_ref numeric;
begin
  -- Кардио очков не даёт — это правило, а не умолчание.
  if new.kind = 'cardio' then
    new.e1rm := null;
    new.e1rm_ref := null;
    new.ri := null;
    new.score := null;
    return new;
  end if;

  -- Неполная силовая строка всё равно упадёт на sets_shape_ck — не мешаем.
  if new.weight_kg is null or new.reps is null or new.rir is null then
    return new;
  end if;

  -- security definer: под RLS вызывающего своя же сессия видна, но definer
  -- здесь ради симметрии с set_set_kind и независимости от будущих политик
  -- (фаза 2 ограничит правку sets окном активной сессии).
  select s.profile_id into v_profile
  from public.sessions s
  where s.id = new.session_id;

  if v_profile is null then
    raise exception 'Сессия % не найдена', new.session_id using errcode = 'foreign_key_violation';
  end if;

  v_window := coalesce(
    (select (gc.value #>> '{}')::int from public.game_config gc where gc.key = 'e1rm_ref_window_days'),
    90);
  v_exponent := coalesce(
    (select (gc.value #>> '{}')::numeric from public.game_config gc where gc.key = 'ri_exponent'),
    2);
  v_cutoff := coalesce(
    (select (gc.value #>> '{}')::numeric from public.game_config gc where gc.key = 'ri_cutoff'),
    0.35);
  v_multiplier := coalesce(
    (select (gc.value #>> '{}')::numeric from public.game_config gc where gc.key = 'score_multiplier'),
    100);
  v_k_effort := coalesce(
    (select gc.value from public.game_config gc where gc.key = 'k_effort'),
    '{"0": 0.95, "1": 1.0, "2": 1.0, "3": 0.75, "4": 0.55, "5": 0.3}'::jsonb);

  new.e1rm := round(new.weight_kg * (1 + new.reps / 30.0), 3);

  -- Максимум за окно НАЗАД от момента лога, включая текущий подход.
  -- Отсчёт от logged_at, а не от now(): пересчёт правкой и досылка из
  -- офлайн-очереди должны давать тот же результат, что и живая вставка.
  select max(st.e1rm) into v_ref
  from public.sets st
  join public.sessions ss on ss.id = st.session_id
  where ss.profile_id = v_profile
    and st.exercise_id = new.exercise_id
    and st.kind = 'strength'
    and st.e1rm is not null
    and st.id <> new.id -- при правке не сравниваемся с собственной старой строкой
    and st.logged_at >= new.logged_at - make_interval(days => v_window)
    and st.logged_at <= new.logged_at;

  new.e1rm_ref := greatest(coalesce(v_ref, 0), new.e1rm);

  -- Вес 0 (работа строго собственным телом) не измерим относительной
  -- интенсивностью: RI и очки нулевые, но строка честно остаётся в журнале.
  if new.e1rm_ref <= 0 then
    new.ri := 0;
    new.score := 0;
    return new;
  end if;

  new.ri := round(new.weight_kg / new.e1rm_ref, 4);

  -- RIR больше 5 берёт значение ключа «5» (так описан сид k_effort).
  v_k := coalesce((v_k_effort ->> least(new.rir, 5)::text)::numeric, 1);

  if new.ri < v_cutoff then
    new.score := 0; -- отсечка: разминка не фармится, флаг «разминка» в UI не нужен
  else
    new.score := round(new.reps * power(new.ri, v_exponent) * v_k * v_multiplier, 3);
  end if;

  return new;
end;
$$;

comment on function public.set_set_score() is 'Считает e1rm/e1rm_ref/RI/score силового подхода при вставке и при правке веса/повторов/RIR. Кардио пропускает: его игровые колонки навсегда null.';

drop trigger if exists sets_set_score on public.sets;
create trigger sets_set_score
  before insert or update of weight_kg, reps, rir, exercise_id on public.sets
  for each row execute function public.set_set_score();

-- ---------------------------------------------------------------------------
-- finish_session: к тоннажу и кардио добавляется сумма очков сессии.
-- Тело повторяет миграцию 0009 с единственным добавлением total_score —
-- сигнатура не меняется, create or replace достаточно.
-- ---------------------------------------------------------------------------
create or replace function public.finish_session(
  p_session_id uuid,
  p_state public.session_state default 'finished',
  p_note text default null
)
returns public.sessions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_profile uuid := (select auth.uid());
  v_session public.sessions%rowtype;
begin
  if v_profile is null then
    raise exception 'Требуется авторизация' using errcode = 'insufficient_privilege';
  end if;

  if p_state not in ('finished', 'abandoned') then
    raise exception 'Недопустимое состояние тренировки' using errcode = 'check_violation';
  end if;

  select s.* into v_session
  from public.sessions s
  where s.id = p_session_id
    and s.profile_id = v_profile;

  if not found then
    raise exception 'Тренировка не найдена' using errcode = 'insufficient_privilege';
  end if;

  -- Закрытую сессию не трогаем: повторный вызов из офлайн-очереди должен быть
  -- безобидным и не может ни воскресить брошенную, ни отменить завершённую.
  if v_session.state <> 'active' then
    return v_session;
  end if;

  -- Память автозаполнения: последний по времени подход каждого элемента дня.
  if p_state = 'finished' then
    with last_set as (
      select distinct on (st.program_item_id)
             st.program_item_id,
             st.kind,
             st.weight_kg,
             st.reps,
             st.duration_sec,
             st.distance_m
      from public.sets st
      where st.session_id = p_session_id
        and st.program_item_id is not null
      order by st.program_item_id, st.logged_at desc, st.order_index desc
    )
    update public.program_items pi
       set last_weight_kg = case when ls.kind = 'strength'
                                 then coalesce(ls.weight_kg, pi.last_weight_kg)
                                 else pi.last_weight_kg end,
           last_reps = case when ls.kind = 'strength'
                            then coalesce(ls.reps, pi.last_reps)
                            else pi.last_reps end,
           last_duration_sec = case when ls.kind = 'cardio'
                                    then coalesce(ls.duration_sec, pi.last_duration_sec)
                                    else pi.last_duration_sec end,
           last_distance_m = case when ls.kind = 'cardio'
                                  then coalesce(ls.distance_m, pi.last_distance_m)
                                  else pi.last_distance_m end
      from last_set ls
     where pi.id = ls.program_item_id;
  end if;

  update public.sessions s
     set state = p_state,
         finished_at = coalesce(s.finished_at, now()),
         note = coalesce(p_note, s.note),
         total_score = t.score,
         total_volume_kg = t.volume_kg,
         total_cardio_sec = t.cardio_sec
    from (
      select
        -- score у кардио всегда null, filter по kind — двойная страховка.
        coalesce(sum(x.score) filter (where x.kind = 'strength'), 0)::numeric(10,2) as score,
        coalesce(sum(x.weight_kg * x.reps) filter (where x.kind = 'strength'), 0)::numeric(12,2) as volume_kg,
        coalesce(sum(x.duration_sec) filter (where x.kind = 'cardio'), 0)::int as cardio_sec
      from public.sets x
      where x.session_id = p_session_id
    ) t
   where s.id = p_session_id
     and s.profile_id = v_profile
  returning s.* into v_session;

  return v_session;
end;
$$;

comment on function public.finish_session(uuid, public.session_state, text) is 'Закрывает сессию (finished/abandoned), пересчитывает очки, тоннаж и время кардио, у завершённой обновляет память автозаполнения в program_items.';

-- ---------------------------------------------------------------------------
-- Backfill: очки для подходов, залогированных до появления триггера.
-- Только строки со score IS NULL — правило «очки не пересчитываются» держится
-- и при повторном прогоне миграции (уже посчитанные строки не трогаются).
-- Окно 90 дней здесь литералом: оно равно сиду e1rm_ref_window_days, а само
-- значение из game_config читается лениво ниже (cfg) для формулы score.
-- ---------------------------------------------------------------------------
with cfg as (
  select
    coalesce((select (value #>> '{}')::numeric from public.game_config where key = 'ri_exponent'), 2) as exponent,
    coalesce((select (value #>> '{}')::numeric from public.game_config where key = 'ri_cutoff'), 0.35) as cutoff,
    coalesce((select (value #>> '{}')::numeric from public.game_config where key = 'score_multiplier'), 100) as multiplier,
    coalesce((select value from public.game_config where key = 'k_effort'),
             '{"0": 0.95, "1": 1.0, "2": 1.0, "3": 0.75, "4": 0.55, "5": 0.3}'::jsonb) as k_effort
),
base as (
  select st.id,
         ss.profile_id,
         st.exercise_id,
         st.logged_at,
         st.weight_kg,
         st.reps,
         st.rir,
         round(st.weight_kg * (1 + st.reps / 30.0), 3) as e1rm
  from public.sets st
  join public.sessions ss on ss.id = st.session_id
  where st.kind = 'strength'
    and st.score is null
    and st.weight_kg is not null
    and st.reps is not null
    and st.rir is not null
),
with_ref as (
  select base.*,
         max(base.e1rm) over (
           partition by base.profile_id, base.exercise_id
           order by base.logged_at
           range between '90 days'::interval preceding and current row
         ) as e1rm_ref
  from base
),
computed as (
  -- score считается от УЖЕ округлённого ri — ровно как в триггере, иначе
  -- задним числом залитые строки отличались бы от живых в третьем знаке.
  select w.id,
         w.e1rm,
         w.e1rm_ref,
         r.ri,
         case
           when r.ri < cfg.cutoff then 0
           else round(
             w.reps
             * power(r.ri, cfg.exponent)
             * coalesce((cfg.k_effort ->> least(w.rir, 5)::text)::numeric, 1)
             * cfg.multiplier, 3)
         end as score
  from with_ref w
  cross join cfg
  cross join lateral (
    select case when w.e1rm_ref <= 0 then 0::numeric
                else round(w.weight_kg / w.e1rm_ref, 4) end as ri
  ) r
)
update public.sets st
   set e1rm = c.e1rm,
       e1rm_ref = c.e1rm_ref,
       ri = c.ri,
       score = c.score
  from computed c
 where st.id = c.id;

-- Итог сессии по уже закрытым тренировкам. Активную не трогаем — её итог
-- посчитает finish_session по полным данным.
update public.sessions s
   set total_score = t.score
  from (
    select x.session_id,
           coalesce(sum(x.score) filter (where x.kind = 'strength'), 0)::numeric(10,2) as score
    from public.sets x
    group by x.session_id
  ) t
 where s.id = t.session_id
   and s.state <> 'active'
   and s.total_score <> t.score;
