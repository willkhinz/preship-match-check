-- Per-photo quality gate results (blur, glare, resolution, retake hints) stored with the reading.
alter table extractions add column quality jsonb;
