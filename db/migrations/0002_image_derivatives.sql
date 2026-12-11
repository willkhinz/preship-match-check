-- Photos are hashed as uploaded (sha256) and stored as a derivative with EXIF/GPS stripped and
-- orientation applied (stored_sha256). The manifest records both hashes and the transform, so the
-- evidence chain survives metadata stripping.
alter table scan_images add column stored_sha256 text check (stored_sha256 ~ '^[0-9a-f]{64}$');
alter table scan_images add column transform text;
