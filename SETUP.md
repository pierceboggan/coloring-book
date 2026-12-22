# ColorBook.ai Setup Guide

## 1. Supabase Setup

### Create Supabase Project
1. Go to [supabase.com](https://supabase.com) and create a new project
2. Copy your project URL and anon key from Settings > API

### Database Schema
Run this SQL in your Supabase SQL editor:

```sql
-- Create images table
CREATE TABLE images (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id TEXT NOT NULL,
  original_url TEXT NOT NULL,
  coloring_page_url TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  name TEXT NOT NULL,
  status TEXT CHECK (status IN ('uploading', 'processing', 'completed', 'error')) DEFAULT 'uploading'
);

-- Create storage bucket for images
INSERT INTO storage.buckets (id, name, public) VALUES ('images', 'images', true);

-- Security migration (safe to rerun; existing rows are not changed)
ALTER TABLE images ENABLE ROW LEVEL SECURITY;

-- Remove the legacy table-wide access and any grants inherited from PUBLIC.
REVOKE ALL PRIVILEGES ON TABLE public.images FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.images TO authenticated;

-- Remove the legacy permissive policies before installing owner-scoped ones.
DROP POLICY IF EXISTS "Users can insert images" ON public.images;
DROP POLICY IF EXISTS "Users can view images" ON public.images;
DROP POLICY IF EXISTS "Users can update their images" ON public.images;
DROP POLICY IF EXISTS images_select_own ON public.images;
DROP POLICY IF EXISTS images_insert_own ON public.images;
DROP POLICY IF EXISTS images_update_own ON public.images;

CREATE POLICY images_select_own ON public.images
  FOR SELECT TO authenticated
  USING (auth.uid()::text = user_id);

CREATE POLICY images_insert_own ON public.images
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid()::text = user_id);

CREATE POLICY images_update_own ON public.images
  FOR UPDATE TO authenticated
  USING (auth.uid()::text = user_id)
  WITH CHECK (auth.uid()::text = user_id);
-- End security migration

-- Storage policies
CREATE POLICY "Anyone can upload images" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'images');
CREATE POLICY "Anyone can view images" ON storage.objects FOR SELECT USING (bucket_id = 'images');
```

For an existing project, run only the **Security migration** statements above in the SQL editor. This migration is idempotent and preserves image rows. Rows with legacy `user_id` values such as `anonymous` will no longer be accessible to client sessions; reconcile or remove those rows separately if they need to be retained. The server-side service role continues to bypass RLS as before.

## 2. OpenAI Setup

1. Get your OpenAI API key from [platform.openai.com](https://platform.openai.com)
2. Make sure you have access to DALL-E 3

## 3. Environment Variables

Update your `.env.local` file:

```env
# Supabase
NEXT_PUBLIC_SUPABASE_URL=your_supabase_project_url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key

# OpenAI
OPENAI_API_KEY=your_openai_api_key

# App
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

## 4. Run the Application

```bash
npm run dev
```

Visit http://localhost:3000 to see your ColorBook.ai application!

## Features Implemented

✅ Beautiful gradient UI with modern design  
✅ Drag & drop image upload  
✅ Supabase integration for storage and database  
✅ OpenAI DALL-E 3 integration for coloring page generation  
✅ Real-time status updates during processing  
✅ Download functionality for generated coloring pages  

## Next Steps (Future Development)

- User authentication with Supabase Auth
- Image gallery and management
- Stripe payment integration
- Sentry monitoring
- User profiles and saved images

## Troubleshooting

- Make sure your Supabase bucket is public
- Verify your OpenAI API key has DALL-E 3 access
- Check that your environment variables are set correctly