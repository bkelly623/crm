-- REVIEW ONLY. Apply explicitly to the intended CRM database after independent review.
-- No Prisma schema changes. Run as the existing server table-owner role.
BEGIN;
CREATE TABLE discovery_report_delivery (
  delivery_id uuid PRIMARY KEY,
  body_hash text NOT NULL CHECK (body_hash ~ '^[0-9a-f]{64}$'),
  recipient_hash text CHECK (recipient_hash ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('reserved','unknown','accepted','failed','expired')),
  provider_id text CHECK (provider_id ~ '^[0-9]{1,30}$'),
  admitted_day date NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((state = 'accepted') = (provider_id IS NOT NULL))
);
CREATE INDEX discovery_report_budget ON discovery_report_delivery (admitted_day, recipient_hash);
ALTER TABLE discovery_report_delivery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON discovery_report_delivery FROM PUBLIC;

CREATE FUNCTION discovery_report_reserve(p_id uuid, p_hash text, p_recipient text)
RETURNS TABLE(status text, provider_id text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE prior public.discovery_report_delivery%ROWTYPE; total bigint; recipient_total bigint;
BEGIN
  IF p_hash !~ '^[0-9a-f]{64}$' OR p_recipient !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid reservation';
  END IF;
  -- One dedicated transaction lock serializes ID claims and daily quota admission.
  PERFORM pg_advisory_xact_lock(247147, 9730);
  SELECT * INTO prior FROM public.discovery_report_delivery WHERE delivery_id = p_id;
  IF FOUND THEN
    IF prior.body_hash <> p_hash THEN RETURN QUERY SELECT 'collision'::text, NULL::text;
    ELSIF prior.state IN ('accepted','failed') THEN RETURN QUERY SELECT prior.state, prior.provider_id;
    ELSE RETURN QUERY SELECT 'unknown'::text, NULL::text;
    END IF;
    RETURN;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE recipient_hash = p_recipient)
    INTO total, recipient_total FROM public.discovery_report_delivery
    WHERE admitted_day = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
  IF total >= 30 OR recipient_total >= 3 THEN
    RETURN QUERY SELECT 'quota'::text, NULL::text; RETURN;
  END IF;
  INSERT INTO public.discovery_report_delivery(delivery_id,body_hash,recipient_hash,state)
    VALUES(p_id,p_hash,p_recipient,'reserved');
  RETURN QUERY SELECT 'reserved'::text, NULL::text;
END $$;
REVOKE ALL ON FUNCTION discovery_report_reserve(uuid,text,text) FROM PUBLIC;

-- Explicit maintenance hook, not a scheduled job. Preserve ID/hash tombstones to
-- prevent old signed payloads being re-signed and resent after metadata expiry.
-- Unknown/reserved records remain untouched until manually reconciled.
CREATE FUNCTION discovery_report_purge() RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  UPDATE public.discovery_report_delivery
  SET state='expired', recipient_hash=NULL, provider_id=NULL, finished_at=NULL
  WHERE state IN ('accepted','failed') AND finished_at < now() - interval '30 days';
$$;
REVOKE ALL ON FUNCTION discovery_report_purge() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON public.discovery_report_delivery FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.discovery_report_reserve(uuid,text,text) FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.discovery_report_purge() FROM %I',r);
    END IF;
  END LOOP;
END $$;
COMMIT;
