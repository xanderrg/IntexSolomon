-- Store accessible descriptions with each photo library asset.
ALTER TABLE public.photo_library
    ADD COLUMN IF NOT EXISTS alt_text text;
