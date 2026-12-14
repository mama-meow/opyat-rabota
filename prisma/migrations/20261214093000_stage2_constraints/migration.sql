-- Этап 2: расширенные ограничения целостности (DATABASE_DESIGN §10–11,
-- согласованная схема: Q-FIN-04/09/10/12, Q-ACC-04, Q-STU-05).
-- Всё, что Prisma не выражает декларативно: CHECK, EXCLUDE, частичные
-- уникальные индексы, отложенные constraint-триггеры.

-- ============ Расширение ============
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ============ CHECK ============
ALTER TABLE "Role" ADD CONSTRAINT "ck_role_code_values"
  CHECK ("code" IN ('ADMIN', 'COMMANDANT'));

ALTER TABLE "Student" ADD CONSTRAINT "ck_student_birthDate_not_future"
  CHECK ("birthDate" IS NULL OR "birthDate" <= CURRENT_DATE);

ALTER TABLE "Floor" ADD CONSTRAINT "ck_floor_number_positive"
  CHECK ("floorNumber" >= 1);

ALTER TABLE "Room" ADD CONSTRAINT "ck_room_capacity_positive"
  CHECK ("capacity" >= 1);

ALTER TABLE "StudentDocument" ADD CONSTRAINT "ck_studentDocument_size_nonnegative"
  CHECK ("sizeBytes" >= 0);

ALTER TABLE "RoomPhoto" ADD CONSTRAINT "ck_roomPhoto_size_nonnegative"
  CHECK ("sizeBytes" >= 0);

ALTER TABLE "Backup" ADD CONSTRAINT "ck_backup_size_nonnegative"
  CHECK ("fileSizeBytes" IS NULL OR "fileSizeBytes" >= 0);

ALTER TABLE "Accommodation" ADD CONSTRAINT "ck_accommodation_dates_order"
  CHECK ("checkOutDate" IS NULL OR "checkOutDate" >= "checkInDate");

ALTER TABLE "finance"."Tariff" ADD CONSTRAINT "ck_tariff_amount_positive"
  CHECK ("amount" > 0);

ALTER TABLE "finance"."Tariff" ADD CONSTRAINT "ck_tariff_validity_order"
  CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");

-- Дефолтный тариф — только глобальный (без привязки к студенту)
ALTER TABLE "finance"."Tariff" ADD CONSTRAINT "ck_tariff_default_global"
  CHECK ("isDefault" = false OR "studentId" IS NULL);

ALTER TABLE "finance"."Charge" ADD CONSTRAINT "ck_charge_amount_positive"
  CHECK ("amount" > 0);

ALTER TABLE "finance"."Charge" ADD CONSTRAINT "ck_charge_period_order"
  CHECK ("periodEnd" >= "periodStart");

ALTER TABLE "finance"."Payment" ADD CONSTRAINT "ck_payment_amount_positive"
  CHECK ("amount" > 0);

ALTER TABLE "finance"."PaymentAllocation" ADD CONSTRAINT "ck_allocation_amount_positive"
  CHECK ("amount" > 0);

ALTER TABLE "finance"."FinancePeriod" ADD CONSTRAINT "ck_finance_period_month"
  CHECK ("month" BETWEEN 1 AND 12);

-- Суммы корректировок положительны; знак определяется типом операции
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "chk_fa_amount_positive"
  CHECK ("amount" > 0);

-- Обязательные ссылки по типам корректировок (согласованная семантика):
-- CHARGE_CORRECTION/WRITE_OFF → chargeId; PAYMENT_CANCELLATION/REFUND → paymentId;
-- PAYMENT_REALLOCATION → paymentId (перенос отражается сменой PaymentAllocation).
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "chk_fa_refs" CHECK (
  ("type" = 'CHARGE_CORRECTION'    AND "chargeId" IS NOT NULL AND "paymentId" IS NULL)
  OR ("type" = 'WRITE_OFF'         AND "chargeId" IS NOT NULL AND "paymentId" IS NULL)
  OR ("type" = 'PAYMENT_CANCELLATION' AND "paymentId" IS NOT NULL AND "chargeId" IS NULL)
  OR ("type" = 'REFUND'            AND "paymentId" IS NOT NULL AND "chargeId" IS NULL)
  OR ("type" = 'PAYMENT_REALLOCATION' AND "paymentId" IS NOT NULL AND "chargeId" IS NULL)
);

-- ============ EXCLUDE: непересечение периодов ============
-- Глобальные активные тарифы не пересекаются; индивидуальные — только
-- в рамках одного студента (разные студенты могут действовать одновременно).
-- Границы: [validFrom, validTo] включительно; validTo NULL → бессрочно.
ALTER TABLE "finance"."Tariff" ADD CONSTRAINT "excl_tariff_global_overlap"
  EXCLUDE USING gist (daterange("validFrom", "validTo" + 1, '[)') WITH &&)
  WHERE ("status" = 'ACTIVE' AND "studentId" IS NULL);

ALTER TABLE "finance"."Tariff" ADD CONSTRAINT "excl_tariff_student_overlap"
  EXCLUDE USING gist ("studentId" WITH =, daterange("validFrom", "validTo" + 1, '[)') WITH &&)
  WHERE ("status" = 'ACTIVE' AND "studentId" IS NOT NULL);

-- Проживания: обе дни включены → [checkInDate, checkOutDate + 1);
-- checkOutDate NULL → бессрочно; CANCELLED не участвуют.
ALTER TABLE "Accommodation" ADD CONSTRAINT "excl_accommodation_overlap"
  EXCLUDE USING gist (
    daterange("checkInDate", "checkOutDate" + 1, '[)') WITH &&,
    "studentId" WITH =
  )
  WHERE ("status" <> 'CANCELLED');

-- ============ Частичные уникальные индексы ============
-- Запрет нескольких активных заселений одного студента (ТЗ §8.4)
CREATE UNIQUE INDEX "uq_accommodation_student_when_active"
  ON "Accommodation"("studentId")
  WHERE "status" = 'ACTIVE';

-- Идемпотентность AUTO-начисления: один активный AUTO-charge
-- на проживание и финансовый период
CREATE UNIQUE INDEX "ux_charges_active_auto"
  ON "finance"."Charge"("accommodationId", "financePeriodId")
  WHERE "type" = 'AUTO' AND "status" = 'ACTIVE';

-- Одно главное фото на комнату
CREATE UNIQUE INDEX "ux_room_photos_main"
  ON "RoomPhoto"("roomId")
  WHERE "isMain" = true;

-- Максимум один активный глобальный тариф по умолчанию;
-- исторические (INACTIVE) дефолтные тарифы хранить можно
CREATE UNIQUE INDEX "ux_tariffs_default"
  ON "finance"."Tariff"(("isDefault"))
  WHERE "isDefault" = true AND "status" = 'ACTIVE';

-- Одна активная аллокация пары платёж/начисление; после отмены старой
-- распределение можно создать заново (CANCELLED в индекс не входит)
CREATE UNIQUE INDEX "ux_allocations_active_payment_charge"
  ON "finance"."PaymentAllocation"("paymentId", "chargeId")
  WHERE "status" = 'ACTIVE';

-- ============ Вспомогательные функции ============

-- Эффективная сумма начисления: amount − CHARGE_CORRECTION − WRITE_OFF
-- (суммы корректировок положительные, знак — по типу операции)
CREATE OR REPLACE FUNCTION finance.charge_effective(p_charge_id uuid)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT c.amount - COALESCE((
        SELECT SUM(fa.amount)
          FROM finance."FinancialAdjustment" fa
         WHERE fa."chargeId" = p_charge_id
           AND fa.type IN ('CHARGE_CORRECTION', 'WRITE_OFF')
      ), 0)
    FROM finance."Charge" c
   WHERE c.id = p_charge_id;
$$;

-- Доступная сумма платежа: amount − REFUND − PAYMENT_CANCELLATION
CREATE OR REPLACE FUNCTION finance.payment_available(p_payment_id uuid)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT p.amount - COALESCE((
        SELECT SUM(fa.amount)
          FROM finance."FinancialAdjustment" fa
         WHERE fa."paymentId" = p_payment_id
           AND fa.type IN ('REFUND', 'PAYMENT_CANCELLATION')
      ), 0)
    FROM finance."Payment" p
   WHERE p.id = p_payment_id;
$$;

CREATE OR REPLACE FUNCTION finance.assert_payment_alloc_ok(p_payment_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_sum    numeric;
  v_avail  numeric;
  v_status "finance"."PaymentStatus";
BEGIN
  IF p_payment_id IS NULL THEN RETURN; END IF;

  SELECT COALESCE(SUM(a.amount), 0) INTO v_sum
    FROM finance."PaymentAllocation" a
   WHERE a."paymentId" = p_payment_id
     AND a.status = 'ACTIVE';

  SELECT finance.payment_available(p_payment_id), p.status
    INTO v_avail, v_status
    FROM finance."Payment" p
   WHERE p.id = p_payment_id;
  IF NOT FOUND THEN RETURN; END IF;

  -- Отменённый платёж (REVERSED) не имеет действующих распределений
  IF v_status = 'REVERSED' AND v_sum > 0 THEN
    RAISE EXCEPTION 'ACTIVE_ALLOCATIONS_ON_REVERSED_PAYMENT: payment=% sum=%',
      p_payment_id, v_sum;
  END IF;

  IF v_sum > v_avail THEN
    RAISE EXCEPTION 'ALLOCATIONS_EXCEED_PAYMENT_AVAILABLE: payment=% sum=% available=%',
      p_payment_id, v_sum, v_avail;
  END IF;
END;$$;

CREATE OR REPLACE FUNCTION finance.assert_charge_alloc_ok(p_charge_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_sum numeric;
  v_eff numeric;
BEGIN
  IF p_charge_id IS NULL THEN RETURN; END IF;

  SELECT COALESCE(SUM(a.amount), 0) INTO v_sum
    FROM finance."PaymentAllocation" a
   WHERE a."chargeId" = p_charge_id
     AND a.status = 'ACTIVE';

  v_eff := finance.charge_effective(p_charge_id);
  IF v_eff IS NULL THEN RETURN; END IF;

  IF v_sum > v_eff THEN
    RAISE EXCEPTION 'ALLOCATIONS_EXCEED_CHARGE: charge=% sum=% effective=%',
      p_charge_id, v_sum, v_eff;
  END IF;
END;$$;

-- ============ Отложенные constraint-триггеры ============

-- Изменения распределений: перепроверка и старых, и новых связанных объектов
CREATE OR REPLACE FUNCTION finance.trg_alloc_check()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM finance.assert_payment_alloc_ok(OLD."paymentId");
    PERFORM finance.assert_charge_alloc_ok(OLD."chargeId");
    RETURN NULL;
  END IF;

  PERFORM finance.assert_payment_alloc_ok(NEW."paymentId");
  PERFORM finance.assert_charge_alloc_ok(NEW."chargeId");

  IF TG_OP = 'UPDATE' THEN
    IF OLD."paymentId" IS DISTINCT FROM NEW."paymentId" THEN
      PERFORM finance.assert_payment_alloc_ok(OLD."paymentId");
    END IF;
    IF OLD."chargeId" IS DISTINCT FROM NEW."chargeId" THEN
      PERFORM finance.assert_charge_alloc_ok(OLD."chargeId");
    END IF;
  END IF;
  RETURN NULL;
END;$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_allocation_limits"
  AFTER INSERT OR UPDATE OR DELETE ON finance."PaymentAllocation"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finance.trg_alloc_check();

-- Изменение суммы/статуса платежа (в т.ч. переход в REVERSED)
CREATE OR REPLACE FUNCTION finance.trg_payment_check()
RETURNS trigger AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM finance.assert_payment_alloc_ok(NEW.id);
  END IF;
  RETURN NULL;
END;$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_payment_state_limit"
  AFTER UPDATE OF amount, status ON finance."Payment"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finance.trg_payment_check();

-- Изменение суммы начисления
CREATE OR REPLACE FUNCTION finance.trg_charge_check()
RETURNS trigger AS $$
BEGIN
  IF NEW.amount IS DISTINCT FROM OLD.amount THEN
    PERFORM finance.assert_charge_alloc_ok(NEW.id);
  END IF;
  RETURN NULL;
END;$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_charge_amount_limit"
  AFTER UPDATE OF amount ON finance."Charge"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finance.trg_charge_check();

-- INSERT/UPDATE/DELETE корректировки: перепроверка старого и нового
-- начисления и платежа
CREATE OR REPLACE FUNCTION finance.trg_adjustment_check()
RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW."chargeId" IS NOT NULL THEN
      PERFORM finance.assert_charge_alloc_ok(NEW."chargeId");
    END IF;
    IF NEW."paymentId" IS NOT NULL THEN
      PERFORM finance.assert_payment_alloc_ok(NEW."paymentId");
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."chargeId" IS DISTINCT FROM NEW."chargeId" AND OLD."chargeId" IS NOT NULL THEN
      PERFORM finance.assert_charge_alloc_ok(OLD."chargeId");
    END IF;
    IF OLD."paymentId" IS DISTINCT FROM NEW."paymentId" AND OLD."paymentId" IS NOT NULL THEN
      PERFORM finance.assert_payment_alloc_ok(OLD."paymentId");
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."chargeId" IS NOT NULL THEN
      PERFORM finance.assert_charge_alloc_ok(OLD."chargeId");
    END IF;
    IF OLD."paymentId" IS NOT NULL THEN
      PERFORM finance.assert_payment_alloc_ok(OLD."paymentId");
    END IF;
  END IF;
  RETURN NULL;
END;$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_adjustment_charge_limit"
  AFTER INSERT OR UPDATE OR DELETE ON finance."FinancialAdjustment"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finance.trg_adjustment_check();

-- ============ Вместимость комнаты ============
-- Точный максимум одновременных проживающих (event-подсчёт по границам
-- периодов) + сериализация конкурентных проверок через блокировку
-- строки комнаты. Участвуют все статусы кроме CANCELLED (ACTIVE и
-- COMPLETED), только периоды, пересекающиеся с проверяемым.
CREATE OR REPLACE FUNCTION public.check_room_capacity()
RETURNS trigger AS $$
DECLARE
  v_cap  integer;
  v_need integer;
  v_new  daterange;
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN NULL; END IF;
  IF NEW.status = 'CANCELLED' THEN RETURN NULL; END IF;

  v_new := daterange(NEW."checkInDate", NEW."checkOutDate" + 1, '[)');

  SELECT capacity INTO v_cap
    FROM public."Room" WHERE id = NEW."roomId" FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  WITH act AS (
    SELECT daterange("checkInDate", "checkOutDate" + 1, '[)') AS p
      FROM public."Accommodation"
     WHERE "roomId" = NEW."roomId"
       AND status <> 'CANCELLED'
       AND id <> NEW.id
       AND daterange("checkInDate", "checkOutDate" + 1, '[)') && v_new
  ),
  pts AS (
    SELECT lower(v_new) AS ts
    UNION
    SELECT lower(p) FROM act
     WHERE lower(p) > lower(v_new)
       AND (upper(v_new) IS NULL OR lower(p) < upper(v_new))
  )
  SELECT COALESCE(MAX(sub.cov), 0) + 1 INTO v_need
    FROM (
      SELECT p2.ts,
             (SELECT COUNT(*) FROM act a WHERE a.p @> p2.ts) AS cov
        FROM pts p2
    ) sub;

  IF v_need > v_cap THEN
    RAISE EXCEPTION 'ROOM_CAPACITY_EXCEEDED: room=% capacity=% need=%',
      NEW."roomId", v_cap, v_need;
  END IF;
  RETURN NULL;
END;$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_room_capacity"
  AFTER INSERT OR UPDATE ON "Accommodation"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.check_room_capacity();
