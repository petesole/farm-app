-- Allow Admin to direct an unplanned Other fuel issue to an outgrower.
-- The allocation is stored on the original issue and appears in that outgrower's
-- monthly category without requiring a vehicle job.
CREATE OR REPLACE FUNCTION public.validate_fuel_issue_outgrower_tracecode()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_tracecode_name text;
  v_tracecode_start_date date;
  v_tracecode_end_date date;
  v_is_other boolean;
BEGIN
  IF NEW.outgrower_tracecode_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT tracecode_name, start_date, end_date
    INTO v_tracecode_name, v_tracecode_start_date, v_tracecode_end_date
  FROM public.tracecode
  WHERE tracecode_id = NEW.outgrower_tracecode_id;

  IF NOT FOUND
     OR upper(trim(v_tracecode_name)) NOT LIKE 'OUT%'
     OR v_tracecode_start_date IS NULL
     OR v_tracecode_start_date > NEW.fuel_issue_date
     OR (v_tracecode_end_date IS NOT NULL AND v_tracecode_end_date < NEW.fuel_issue_date) THEN
    RAISE EXCEPTION 'Choose an outgrower trace code that was active on the issue date.';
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
    RAISE EXCEPTION 'An issue with a crop or job allocation cannot be changed to a direct outgrower issue.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_assign_unplanned_fuel_to_outgrower(
  p_fuel_issue_id bigint,
  p_outgrower_tracecode_id bigint
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_issue public.fuel_issue%ROWTYPE;
  v_trace public.tracecode%ROWTYPE;
BEGIN
  IF NOT (public.my_farm_app_roles() @> ARRAY['admin']::text[]) THEN
    RAISE EXCEPTION 'Only Admin can assign an unplanned fuel issue to an outgrower'
      USING ERRCODE = '42501';
  END IF;

  SELECT fi.* INTO v_issue
  FROM public.fuel_issue fi
  WHERE fi.fuel_issue_id = p_fuel_issue_id
    AND fi.vehicle_id = 50
    AND fi.outgrower_tracecode_id IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unplanned Other fuel issue was not found or is already assigned';
  END IF;

  SELECT * INTO v_trace
  FROM public.tracecode
  WHERE tracecode_id = p_outgrower_tracecode_id;

  IF NOT FOUND
     OR upper(trim(v_trace.tracecode_name)) NOT LIKE 'OUT%'
     OR v_trace.start_date IS NULL
     OR v_trace.start_date > v_issue.fuel_issue_date
     OR (v_trace.end_date IS NOT NULL AND v_trace.end_date < v_issue.fuel_issue_date) THEN
    RAISE EXCEPTION 'Choose an outgrower trace code that was active on the issue date';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.fuel_allocation
    WHERE fuel_issue_id = p_fuel_issue_id
  ) THEN
    RAISE EXCEPTION 'This Other issue already has a crop or job allocation; it cannot also be assigned directly to an outgrower.';
  END IF;

  UPDATE public.fuel_issue
  SET outgrower_tracecode_id = p_outgrower_tracecode_id
  WHERE fuel_issue_id = p_fuel_issue_id;

  RETURN v_issue.fuel_issued;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_assign_unplanned_fuel_to_outgrower(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_assign_unplanned_fuel_to_outgrower(bigint, bigint) TO authenticated;
