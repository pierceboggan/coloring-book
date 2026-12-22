CREATE TABLE public.provider_evaluation_usage (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX provider_evaluation_usage_user_created_idx
  ON public.provider_evaluation_usage (user_id, created_at DESC);

ALTER TABLE public.provider_evaluation_usage ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.reserve_provider_evaluation(p_user_id uuid)
RETURNS TABLE(allowed boolean, reason text, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_recent_count integer;
  v_daily_count integer;
  v_oldest_recent timestamptz;
  v_oldest_daily timestamptz;
  v_retry_at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  DELETE FROM public.provider_evaluation_usage
  WHERE user_id = p_user_id
    AND created_at <= v_now - interval '1 day';

  SELECT
    count(*) FILTER (WHERE created_at > v_now - interval '1 minute'),
    count(*),
    min(created_at) FILTER (WHERE created_at > v_now - interval '1 minute'),
    min(created_at)
  INTO v_recent_count, v_daily_count, v_oldest_recent, v_oldest_daily
  FROM public.provider_evaluation_usage
  WHERE user_id = p_user_id
    AND created_at > v_now - interval '1 day';

  IF v_recent_count >= 3 THEN
    v_retry_at := v_oldest_recent + interval '1 minute';
    RETURN QUERY SELECT false, 'rate_limit'::text,
      greatest(1, ceil(extract(epoch FROM (v_retry_at - v_now)))::integer);
    RETURN;
  END IF;

  IF v_daily_count >= 20 THEN
    v_retry_at := v_oldest_daily + interval '1 day';
    RETURN QUERY SELECT false, 'daily_quota'::text,
      greatest(1, ceil(extract(epoch FROM (v_retry_at - v_now)))::integer);
    RETURN;
  END IF;

  INSERT INTO public.provider_evaluation_usage(user_id, created_at)
  VALUES (p_user_id, v_now);

  RETURN QUERY SELECT true, 'allowed'::text, 0;
END;
$$;

REVOKE ALL ON TABLE public.provider_evaluation_usage FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_provider_evaluation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_provider_evaluation(uuid) TO service_role;
