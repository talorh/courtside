-- When a phone last asked for somewhere to send a part of a video (upload-service.ts partUrls): a part still on its way
-- counts as sending, so nothing saves the video while it's going up. Null until then. Only adds a column.
ALTER TABLE videos ADD COLUMN parts_asked_at TEXT;
