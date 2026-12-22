CREATE TABLE IF NOT EXISTS public.prompt_remix_usage_buckets (
  bucket_start timestamptz NOT NULL,
  scope text NOT NULL,
  prompt_count integer NOT NULL DEFAULT 0 CHECK (prompt_count >= 0),
  PRIMARY KEY (bucket_start, scope)
);

ALTER TABLE public.prompt_remix_usage_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.prompt_remix_usage_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.prompt_remix_usage_buckets TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_prompt_remix_budget(
  p_user_id uuid,
  p_prompt_count integer,
  p_user_hourly_limit integer,
  p_global_hourly_limit integer
)
RETURNS TABLE (allowed boolean, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  current_bucket timestamptz :=
    date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  user_count integer;
  global_count integer;
  retry_seconds integer;
BEGIN
  IF p_user_id IS NULL
    OR p_prompt_count IS NULL
    OR p_user_hourly_limit IS NULL
    OR p_global_hourly_limit IS NULL
    OR p_prompt_count < 1
    OR p_user_hourly_limit < 1
    OR p_global_hourly_limit < 1 THEN
    RAISE EXCEPTION 'Invalid prompt remix budget reservation';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'prompt-remix-budget:' || EXTRACT(EPOCH FROM current_bucket)::bigint::text,
      0
    )
  );

  DELETE FROM public.prompt_remix_usage_buckets
  WHERE bucket_start < current_bucket - interval '24 hours';

  SELECT COALESCE(usage.prompt_count, 0)
  INTO user_count
  FROM (VALUES (1)) AS seed(value)
  LEFT JOIN public.prompt_remix_usage_buckets AS usage
    ON usage.bucket_start = current_bucket
    AND usage.scope = 'user:' || p_user_id::text;

  SELECT COALESCE(usage.prompt_count, 0)
  INTO global_count
  FROM (VALUES (1)) AS seed(value)
  LEFT JOIN public.prompt_remix_usage_buckets AS usage
    ON usage.bucket_start = current_bucket
    AND usage.scope = 'global';

  IF user_count + p_prompt_count > p_user_hourly_limit
    OR global_count + p_prompt_count > p_global_hourly_limit THEN
    retry_seconds := GREATEST(
      1,
      CEIL(EXTRACT(EPOCH FROM (current_bucket + interval '1 hour' - now()))::numeric)::integer
    );
    RETURN QUERY SELECT false, retry_seconds;
    RETURN;
  END IF;

  INSERT INTO public.prompt_remix_usage_buckets (bucket_start, scope, prompt_count)
  VALUES
    (current_bucket, 'user:' || p_user_id::text, p_prompt_count),
    (current_bucket, 'global', p_prompt_count)
  ON CONFLICT (bucket_start, scope)
  DO UPDATE SET prompt_count = public.prompt_remix_usage_buckets.prompt_count + EXCLUDED.prompt_count;

  RETURN QUERY SELECT true, 0;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_prompt_remix_budget(uuid, integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_prompt_remix_budget(uuid, integer, integer, integer)
  TO service_role;
