-- users.workingHours JSON shape (handoff item 9). Agreed contract:
--   NULL                                  = no hours set
--   { "mon": [["08:00","17:00"]], "tue": [["08:00","12:00"],["13:00","17:00"]], ... }
-- Keys: mon tue wed thu fri sat sun (any subset; a missing day means not working). Each value is an array of
-- [start, end] pairs, 24-hour "HH:MM" wall-clock times in the timezone of the user's city (all demo cities:
-- Asia/Manila), start < end, intervals sorted and non-overlapping. weeklyHours = sum of all interval lengths.
-- Enforced by a CHECK so a malformed value can never be stored; the API derives StaffMember.weeklyHours from it.

CREATE FUNCTION app_working_hours_valid(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  k text; day jsonb; iv jsonb; prev_end text;
BEGIN
  IF p IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN false; END IF;
  FOR k, day IN SELECT * FROM jsonb_each(p) LOOP
    IF k NOT IN ('mon','tue','wed','thu','fri','sat','sun') THEN RETURN false; END IF;
    IF jsonb_typeof(day) <> 'array' THEN RETURN false; END IF;
    prev_end := NULL;
    FOR iv IN SELECT * FROM jsonb_array_elements(day) LOOP
      IF jsonb_typeof(iv) <> 'array' OR jsonb_array_length(iv) <> 2 THEN RETURN false; END IF;
      IF jsonb_typeof(iv -> 0) <> 'string' OR jsonb_typeof(iv -> 1) <> 'string' THEN RETURN false; END IF;
      IF (iv ->> 0) !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR (iv ->> 1) !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RETURN false;
      END IF;
      IF (iv ->> 0) >= (iv ->> 1) THEN RETURN false; END IF;               -- start < end ("HH:MM" sorts as text)
      IF prev_end IS NOT NULL AND (iv ->> 0) < prev_end THEN RETURN false; END IF;  -- sorted, no overlap
      prev_end := iv ->> 1;
    END LOOP;
  END LOOP;
  RETURN true;
END $$;

ALTER TABLE "users" ADD CONSTRAINT users_working_hours_shape CHECK (app_working_hours_valid("workingHours"));

/* DOWN (manual): ALTER TABLE "users" DROP CONSTRAINT users_working_hours_shape; DROP FUNCTION app_working_hours_valid(jsonb); */
