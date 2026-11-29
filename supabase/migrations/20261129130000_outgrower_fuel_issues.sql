-- Direct fuel issues to outgrowers from Fuel Issue > Other.
-- Existing issue records are not backfilled or reclassified.
ALTER TABLE public.fuel_issue
  ADD COLUMN IF NOT EXISTS outgrower_tracecode_id bigint;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fuel_issue_outgrower_tracecode_id_fkey'
      AND conrelid = 'public.fuel_issue'::regclass
  ) THEN
    ALTER TABLE public.fuel_issue
      ADD CONSTRAINT fuel_issue_outgrower_tracecode_id_fkey
      FOREIGN KEY (outgrower_tracecode_id)
      REFERENCES public.tracecode(tracecode_id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS fuel_issue_outgrower_date_idx
  ON public.fuel_issue (outgrower_tracecode_id, fuel_issue_date)
  WHERE outgrower_tracecode_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_fuel_issue_outgrower_tracecode()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_tracecode_name text;
  v_tracecode_end_date date;
  v_is_other boolean;
BEGIN
  IF NEW.outgrower_tracecode_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT tracecode_name, end_date
    INTO v_tracecode_name, v_tracecode_end_date
  FROM public.tracecode
  WHERE tracecode_id = NEW.outgrower_tracecode_id;

  IF NOT FOUND OR upper(trim(v_tracecode_name)) NOT LIKE 'OUT%' OR v_tracecode_end_date IS NOT NULL THEN
    RAISE EXCEPTION 'Select an active outgrower trace code.';
  END IF;

  SELECT is_other INTO v_is_other
  FROM public.vehicle
  WHERE vehicle_id = NEW.vehicle_id;

  IF NOT FOUND OR NOT coalesce(v_is_other, false) THEN
    RAISE EXCEPTION 'Direct outgrower fuel issues must be entered under Other.';
  END IF;

  IF NEW.meter_reading IS NOT NULL THEN
    RAISE EXCEPTION 'A direct outgrower fuel issue cannot have a vehicle meter reading.';
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public.fuel_allocation
    WHERE fuel_issue_id = NEW.fuel_issue_id
  ) THEN
    RAISE EXCEPTION 'An allocated vehicle issue cannot be changed into a direct outgrower issue.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS fuel_issue_validate_outgrower_tracecode ON public.fuel_issue;
CREATE TRIGGER fuel_issue_validate_outgrower_tracecode
BEFORE INSERT OR UPDATE OF outgrower_tracecode_id, vehicle_id, meter_reading
ON public.fuel_issue
FOR EACH ROW
EXECUTE FUNCTION public.validate_fuel_issue_outgrower_tracecode();

CREATE OR REPLACE FUNCTION public.prevent_allocation_to_outgrower_issue()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.fuel_issue
    WHERE fuel_issue_id = NEW.fuel_issue_id
      AND outgrower_tracecode_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'This fuel issue is already assigned directly to an outgrower trace code.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS fuel_allocation_block_outgrower_issue ON public.fuel_allocation;
CREATE TRIGGER fuel_allocation_block_outgrower_issue
BEFORE INSERT OR UPDATE OF fuel_issue_id
ON public.fuel_allocation
FOR EACH ROW
EXECUTE FUNCTION public.prevent_allocation_to_outgrower_issue();

CREATE OR REPLACE FUNCTION public.get_monthly_fuel_allocations(p_month date)
RETURNS TABLE(bucket text, total_liters numeric)
LANGUAGE sql
STABLE
AS $function$
WITH bounds AS (
  SELECT date_trunc('month',p_month)::date AS d1,
         (date_trunc('month',p_month)+interval '1 month')::date AS d2
), sole_vehicles AS (
  SELECT 'Mr & Mrs Sole'::text AS bucket,sum(fi.fuel_issued)::numeric AS liters
  FROM public.fuel_issue fi JOIN bounds b ON fi.fuel_issue_date>=b.d1 AND fi.fuel_issue_date<b.d2
  WHERE fi.vehicle_id IN (44,71) GROUP BY 1
), assign2_general AS (
  SELECT 'General'::text AS bucket,sum(fi.fuel_issued)::numeric AS liters
  FROM public.fuel_issue fi JOIN public.vehicle v ON v.vehicle_id=fi.vehicle_id
  JOIN bounds b ON fi.fuel_issue_date>=b.d1 AND fi.fuel_issue_date<b.d2
  WHERE v.vehicle_assignment_id=2 AND fi.vehicle_id<>50 AND fi.vehicle_id NOT IN (44,71) GROUP BY 1
), a4_no_alloc_general AS (
  SELECT 'General'::text AS bucket,sum(fi.fuel_issued)::numeric AS liters
  FROM public.fuel_issue fi JOIN public.vehicle v ON v.vehicle_id=fi.vehicle_id
  JOIN bounds b ON fi.fuel_issue_date>=b.d1 AND fi.fuel_issue_date<b.d2
  WHERE fi.vehicle_id<>50 AND fi.vehicle_id NOT IN (44,71) AND v.vehicle_assignment_id=4
    AND NOT EXISTS(SELECT 1 FROM public.fuel_allocation fa WHERE fa.fuel_issue_id=fi.fuel_issue_id) GROUP BY 1
), normal_alloc AS (
  SELECT CASE WHEN public.fuel_trace_is_agri_orange(fa.tracecode_id) THEN 'Agri Orange'
    WHEN tc.crop_id=19 THEN 'General' ELSE coalesce(c.crop_name,'General') END AS bucket,
    sum(fa.fuel_allocated)::numeric AS liters
  FROM public.fuel_allocation fa JOIN public.fuel_issue fi ON fi.fuel_issue_id=fa.fuel_issue_id
  JOIN public.vehicle v ON v.vehicle_id=fi.vehicle_id
  LEFT JOIN public.tracecode tc ON tc.tracecode_id=fa.tracecode_id
  LEFT JOIN public.crop c ON c.crop_id=tc.crop_id JOIN bounds b ON fi.fuel_issue_date>=b.d1 AND fi.fuel_issue_date<b.d2
  WHERE fi.vehicle_id=50 OR (fi.vehicle_id NOT IN (44,71) AND v.vehicle_assignment_id<>2) GROUP BY 1
), outgrower_direct AS (
  SELECT tc.tracecode_name::text AS bucket, sum(fi.fuel_issued)::numeric AS liters
  FROM public.fuel_issue fi
  JOIN public.tracecode tc ON tc.tracecode_id=fi.outgrower_tracecode_id
  JOIN bounds b ON fi.fuel_issue_date>=b.d1 AND fi.fuel_issue_date<b.d2
  WHERE fi.outgrower_tracecode_id IS NOT NULL
  GROUP BY tc.tracecode_name
), gen_usage AS (
  SELECT fgu.fuel_gen_usage_id,coalesce(fgu.fuel_used,fgu.hours_used*v.consumption)::numeric AS gen_liters
  FROM public.fuel_gen_usage fgu JOIN public.vehicle v ON v.vehicle_id=fgu.vehicle_id
  JOIN bounds b ON fgu.generator_date>=b.d1 AND fgu.generator_date<b.d2
  WHERE v.vehicle_assignment_id=3
), gen_rows AS (
  SELECT gu.fuel_gen_usage_id,gu.gen_liters,fga.tracecode_id,coalesce(tc.tracecode_size,0)::numeric AS tracecode_size,
    CASE WHEN public.fuel_trace_is_agri_orange(fga.tracecode_id) THEN 'Agri Orange'
      WHEN tc.crop_id=19 THEN 'General' ELSE coalesce(c.crop_name,'General') END AS bucket
  FROM gen_usage gu JOIN public.fuel_gen_allocation fga ON fga.fuel_gen_usage_id=gu.fuel_gen_usage_id
  LEFT JOIN public.tracecode tc ON tc.tracecode_id=fga.tracecode_id
  LEFT JOIN public.crop c ON c.crop_id=tc.crop_id
), gen_totals AS (
  SELECT fuel_gen_usage_id,sum(tracecode_size)::numeric AS total_size FROM gen_rows GROUP BY fuel_gen_usage_id
), gen_scaled AS (
  SELECT gr.bucket,sum(CASE WHEN gt.total_size>0 THEN gr.gen_liters*(gr.tracecode_size/gt.total_size) ELSE 0 END)::numeric AS liters
  FROM gen_rows gr JOIN gen_totals gt ON gt.fuel_gen_usage_id=gr.fuel_gen_usage_id GROUP BY gr.bucket
)
SELECT bucket,sum(liters)::numeric AS total_liters FROM (
  SELECT * FROM sole_vehicles
  UNION ALL SELECT * FROM assign2_general
  UNION ALL SELECT * FROM a4_no_alloc_general
  UNION ALL SELECT * FROM normal_alloc
  UNION ALL SELECT * FROM gen_scaled
  UNION ALL SELECT * FROM outgrower_direct
) x GROUP BY bucket
ORDER BY CASE
  WHEN bucket='Agri Orange' THEN 1
  WHEN bucket='Mr & Mrs Sole' THEN 2
  WHEN upper(bucket) LIKE 'OUT%' THEN 3
  ELSE 0
END, lower(bucket);
$function$;

CREATE OR REPLACE FUNCTION public.get_monthly_unplanned_fuel_issues(p_month date)
RETURNS TABLE(
  fuel_issue_id bigint,
  fuel_issue_date date,
  vehicle_name text,
  notes text,
  fuel_issued numeric,
  fuel_allocated numeric,
  fuel_unallocated numeric
)
LANGUAGE sql
STABLE
AS $function$
WITH bounds AS (
  SELECT date_trunc('month', p_month)::date AS d1,
         (date_trunc('month', p_month) + interval '1 month')::date AS d2
)
SELECT fi.fuel_issue_id,
       fi.fuel_issue_date,
       coalesce(v.vehicle_name, 'Other')::text AS vehicle_name,
       coalesce(nullif(trim(fi.notes), ''), 'Unplanned trip')::text AS notes,
       fi.fuel_issued::numeric,
       coalesce(sum(fa.fuel_allocated), 0)::numeric AS fuel_allocated,
       greatest(fi.fuel_issued - coalesce(sum(fa.fuel_allocated), 0), 0)::numeric AS fuel_unallocated
FROM public.fuel_issue fi
JOIN public.vehicle v ON v.vehicle_id = fi.vehicle_id
JOIN bounds b ON fi.fuel_issue_date >= b.d1 AND fi.fuel_issue_date < b.d2
LEFT JOIN public.fuel_allocation fa ON fa.fuel_issue_id = fi.fuel_issue_id
WHERE fi.vehicle_id = 50
  AND fi.outgrower_tracecode_id IS NULL
GROUP BY fi.fuel_issue_id, fi.fuel_issue_date, v.vehicle_name, fi.notes, fi.fuel_issued
HAVING greatest(fi.fuel_issued - coalesce(sum(fa.fuel_allocated), 0), 0) > 0
ORDER BY fi.fuel_issue_date, fi.fuel_issue_id;
$function$;

COMMENT ON COLUMN public.fuel_issue.outgrower_tracecode_id IS
  'Direct recipient code for fuel issues made to an outgrower under the Fuel Issue Other selection; not a vehicle/job allocation.';
