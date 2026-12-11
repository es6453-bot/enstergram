CREATE TABLE game_sessions (
 id TEXT PRIMARY KEY NOT NULL,
 name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live','ended')),
 created INTEGER NOT NULL,
 ended INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_live_game ON game_sessions(status) WHERE status='live';
--> statement-breakpoint
CREATE TABLE game_queue (
 id TEXT PRIMARY KEY NOT NULL,
 session_id TEXT NOT NULL REFERENCES game_sessions(id),
 prompt_id TEXT REFERENCES prompts(id),
 prompt TEXT NOT NULL,
 position INTEGER NOT NULL,
 round_id TEXT UNIQUE REFERENCES rounds(id),
 removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1))
);
--> statement-breakpoint
CREATE INDEX game_queue_order ON game_queue(session_id,position,id);
--> statement-breakpoint
CREATE TABLE game_session_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 submission_seconds INTEGER NOT NULL CHECK(submission_seconds BETWEEN 10 AND 1800),
 voting_seconds INTEGER NOT NULL CHECK(voting_seconds BETWEEN 10 AND 1800)
);
--> statement-breakpoint
CREATE TABLE submission_presentation (
 submission_id TEXT PRIMARY KEY NOT NULL REFERENCES submissions(id),
 border TEXT NOT NULL CHECK(json_valid(border))
);
--> statement-breakpoint
CREATE TRIGGER snapshot_response_border AFTER INSERT ON submissions BEGIN
 INSERT INTO submission_presentation(submission_id,border)
 VALUES(NEW.id,COALESCE((SELECT json_extract(data,'$.responseBorder') FROM profile_styles WHERE user_id=NEW.user_id),'{}'));
END;
--> statement-breakpoint
CREATE TRIGGER update_response_border AFTER UPDATE OF content,updated ON submissions BEGIN
 INSERT INTO submission_presentation(submission_id,border)
 VALUES(NEW.id,COALESCE((SELECT json_extract(data,'$.responseBorder') FROM profile_styles WHERE user_id=NEW.user_id),'{}'))
 ON CONFLICT(submission_id) DO UPDATE SET border=excluded.border;
END;
--> statement-breakpoint
CREATE TRIGGER preserve_started_queue BEFORE UPDATE ON game_queue
WHEN OLD.round_id IS NOT NULL AND (NEW.round_id IS NOT OLD.round_id OR NEW.session_id<>OLD.session_id OR NEW.prompt<>OLD.prompt OR NEW.removed<>OLD.removed)
BEGIN SELECT RAISE(ABORT,'A started prompt is immutable'); END;
