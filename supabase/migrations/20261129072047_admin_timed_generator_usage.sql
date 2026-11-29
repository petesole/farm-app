-- Admin-only timed generator fuel usage and chronological history.
-- Existing usage rows retain their original date and hours; their unknown times remain NULL.
ALTER TABLE public.fuel_gen_usage
  ADD COLUMN start_date date,
  ADD COLUMN start_time time without time zone,
  ADD COLUMN end_date date,
  ADD COLUMN end_time time without time zone,
  ADD COLUMN fuel_used numeric;

ALTER TABLE public.fuel_gen_usage
  ADD CONSTRAINT fuel_gen_usage_timed_fields_check CHECK (
    (start_date IS NULL AND start_time IS NULL AND end_date IS NULL AND end_time IS NULL AND fuel_used IS NULL)
    OR
    (start_date IS NOT NULL AND start_time IS NOT NULL AND end_date IS NOT NULL AND end_time IS NOT NULL
     AND fuel_used IS NOT NULL AND start_date = generator_date AND fuel_used > 0 AND hours_used > 0
     AND (end_date + end_time) > (start_date + start_time))
  );

CREATE OR REPLACE VIEW public.fuel_gen_balance_v AS
WITH issued AS (
  SELECT vehicle_id, coalesce(sum(fuel_issued),0)::numeric(12,3) AS total_issued
  FROM public.fuel_issue GROUP BY vehicle_id
), used AS (
  SELECT fgu.vehicle_id,
         coalesce(sum(coalesce(fgu.fuel_used, fgu.hours_used * coalesce(v.consumption,0))),0)::numeric(12,3) AS total_used
  FROM public.fuel_gen_usage fgu
  JOIN public.vehicle v ON v.vehicle_id=fgu.vehicle_id
  GROUP BY fgu.vehicle_id
)
SELECT v.vehicle_id,v.vehicle_name,v.vehicle_assignment_id,v.consumption::numeric(12,3) AS consumption,
       (coalesce(i.total_issued,0)-coalesce(u.total_used,0))::numeric(12,3) AS fuel_remaining,
       CASE WHEN coalesce(v.consumption,0)>0
         THEN ((coalesce(i.total_issued,0)-coalesce(u.total_used,0))/v.consumption)::numeric(12,3)
         ELSE NULL::numeric END AS hours_remaining
FROM public.vehicle v
LEFT JOIN issued i ON i.vehicle_id=v.vehicle_id
LEFT JOIN used u ON u.vehicle_id=v.vehicle_id
WHERE v.vehicle_assignment_id=3;

REVOKE ALL ON public.fuel_gen_balance_v FROM anon;
GRANT SELECT ON public.fuel_gen_balance_v TO authenticated;

ALTER TABLE public.fuel_gen_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fuel_gen_allocation ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fuel_gen_usage_authenticated_read ON public.fuel_gen_usage;
CREATE POLICY fuel_gen_usage_authenticated_read ON public.fuel_gen_usage
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS fuel_gen_allocation_authenticated_read ON public.fuel_gen_allocation;
CREATE POLICY fuel_gen_allocation_authenticated_read ON public.fuel_gen_allocation
  FOR SELECT TO authenticated USING (true);

REVOKE ALL ON public.fuel_gen_usage, public.fuel_gen_allocation FROM anon, authenticated;
GRANT SELECT ON public.fuel_gen_usage, public.fuel_gen_allocation TO authenticated;

CREATE OR REPLACE FUNCTION public.create_fuel_gen_usage_with_tracecodes(
  p_vehicle_id bigint, p_generator_date date, p_hours_used numeric, p_tracecode_ids bigint[]
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NOT (public.my_farm_app_roles() @> ARRAY['admin']::text[]) THEN
    RAISE EXCEPTION 'Only Admin can record generator usage' USING ERRCODE='42501';
  END IF;
  RAISE EXCEPTION 'Please update the app and enter generator usage with start and end date and time';
END;
$function$;

REVOKE ALL ON FUNCTION public.create_fuel_gen_usage_with_tracecodes(bigint,date,numeric,bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_fuel_gen_usage_with_tracecodes(bigint,date,numeric,bigint[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_create_fuel_gen_usage_with_tracecodes(
  p_vehicle_id bigint,
  p_start_date date,
  p_start_time time without time zone,
  p_end_date date,
  p_end_time time without time zone,
  p_tracecode_ids bigint[]
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_vehicle public.vehicle%ROWTYPE;
  v_usage_id bigint;
  v_start timestamp without time zone;
  v_end timestamp without time zone;
  v_hours numeric;
  v_fuel_used numeric;
  v_fuel_issued numeric;
  v_fuel_used_before numeric;
  v_last_date date;
BEGIN
  IF auth.uid() IS NULL OR NOT (public.my_farm_app_roles() @> ARRAY['admin']::text[]) THEN
    RAISE EXCEPTION 'Only Admin can record generator usage' USING ERRCODE='42501';
  END IF;
  IF p_vehicle_id IS NULL OR p_start_date IS NULL OR p_start_time IS NULL OR p_end_date IS NULL OR p_end_time IS NULL THEN
    RAISE EXCEPTION 'Start and end date and time are required';
  END IF;
  SELECT * INTO v_vehicle FROM public.vehicle WHERE vehicle_id=p_vehicle_id FOR UPDATE;
  IF NOT FOUND OR v_vehicle.vehicle_assignment_id <> 3 THEN RAISE EXCEPTION 'Generator not found'; END IF;
  IF coalesce(v_vehicle.consumption,0)<=0 THEN RAISE EXCEPTION 'Generator consumption must be set above zero'; END IF;

  v_start := p_start_date+p_start_time;
  v_end := p_end_date+p_end_time;
  IF v_end<=v_start THEN RAISE EXCEPTION 'End must be after start'; END IF;
  IF p_start_date > (timezone('Africa/Harare',now()))::date
     OR p_end_date > (timezone('Africa/Harare',now()))::date
     OR v_end > (timezone('Africa/Harare',now()))::timestamp THEN
    RAISE EXCEPTION 'Generator usage cannot end in the future';
  END IF;

  IF p_start_date <> (SELECT max(generator_date) FROM public.fuel_gen_usage WHERE vehicle_id=p_vehicle_id)
     AND EXISTS (SELECT 1 FROM public.fuel_gen_usage WHERE vehicle_id=p_vehicle_id) THEN
    SELECT max(generator_date) INTO v_last_date FROM public.fuel_gen_usage WHERE vehicle_id=p_vehicle_id;
    IF p_start_date < v_last_date THEN RAISE EXCEPTION 'Start date cannot be before the last usage date'; END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.fuel_gen_usage fgu
    WHERE fgu.vehicle_id=p_vehicle_id
      AND fgu.start_date IS NULL
      AND fgu.generator_date BETWEEN p_start_date AND p_end_date
  ) THEN RAISE EXCEPTION 'A historical date-only usage blocks this date range'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.fuel_gen_usage fgu
    WHERE fgu.vehicle_id=p_vehicle_id
      AND fgu.start_date IS NOT NULL
      AND v_start < (fgu.end_date+fgu.end_time)
      AND v_end > (fgu.start_date+fgu.start_time)
  ) THEN RAISE EXCEPTION 'This generator time overlaps an existing usage'; END IF;

  IF p_tracecode_ids IS NULL OR cardinality(p_tracecode_ids)=0
     OR array_position(p_tracecode_ids,NULL) IS NOT NULL
     OR cardinality(p_tracecode_ids)<>(SELECT count(DISTINCT x) FROM unnest(p_tracecode_ids) x) THEN
    RAISE EXCEPTION 'Select one or more different trace codes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(p_tracecode_ids) x
    LEFT JOIN public.tracecode tc ON tc.tracecode_id=x
    WHERE tc.tracecode_id IS NULL OR tc.start_date IS NULL OR tc.start_date>p_start_date
       OR (tc.end_date IS NOT NULL AND tc.end_date<p_end_date)
  ) THEN RAISE EXCEPTION 'Each selected trace code must be active for the full run'; END IF;

  v_hours := extract(epoch FROM (v_end-v_start))/3600;
  v_fuel_used := v_hours*v_vehicle.consumption;
  SELECT coalesce(sum(fuel_issued),0) INTO v_fuel_issued FROM public.fuel_issue WHERE vehicle_id=p_vehicle_id;
  SELECT coalesce(sum(coalesce(fuel_used,hours_used*v_vehicle.consumption)),0)
    INTO v_fuel_used_before FROM public.fuel_gen_usage WHERE vehicle_id=p_vehicle_id;
  IF v_fuel_used > v_fuel_issued-v_fuel_used_before THEN
    RAISE EXCEPTION 'Fuel used exceeds the available generator balance';
  END IF;

  INSERT INTO public.fuel_gen_usage(vehicle_id,generator_date,hours_used,start_date,start_time,end_date,end_time,fuel_used)
  VALUES(p_vehicle_id,p_start_date,v_hours,p_start_date,p_start_time,p_end_date,p_end_time,v_fuel_used)
  RETURNING fuel_gen_usage_id INTO v_usage_id;
  INSERT INTO public.fuel_gen_allocation(fuel_gen_usage_id,tracecode_id)
  SELECT v_usage_id,x FROM unnest(p_tracecode_ids) x;
  RETURN v_usage_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_create_fuel_gen_usage_with_tracecodes(bigint,date,time without time zone,date,time without time zone,bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_fuel_gen_usage_with_tracecodes(bigint,date,time without time zone,date,time without time zone,bigint[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_monthly_fuel_allocations(p_month date)
RETURNS TABLE(bucket text, total_liters numeric)
LANGUAGE sql
STABLE
AS $function$
WITH bounds AS (
  SELECT date_trunc('month',p_month)::date AS d1,(date_trunc('month',p_month)+interval '1 month')::date AS d2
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
  SELECT * FROM sole_vehicles UNION ALL SELECT * FROM assign2_general UNION ALL SELECT * FROM a4_no_alloc_general
  UNION ALL SELECT * FROM normal_alloc UNION ALL SELECT * FROM gen_scaled
) x GROUP BY bucket
ORDER BY CASE WHEN bucket='Agri Orange' THEN 1 WHEN bucket='Mr & Mrs Sole' THEN 2 ELSE 0 END,lower(bucket);
$function$;
