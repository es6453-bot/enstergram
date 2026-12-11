CREATE TABLE `game_lobby_members` (
	`session_id` text NOT NULL,
	`user_id` text NOT NULL,
	`joined` integer NOT NULL,
	`ready` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `game_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "lobby_ready" CHECK("game_lobby_members"."ready" IN (0,1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_lobby_membership` ON `game_lobby_members` (`session_id`,`user_id`);--> statement-breakpoint
ALTER TABLE `game_sessions` ADD `lobby_enabled` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE game_sessions SET lobby_enabled=1 WHERE status='live'
 AND NOT EXISTS(SELECT 1 FROM game_queue WHERE session_id=game_sessions.id AND round_id IS NOT NULL);
--> statement-breakpoint
CREATE TRIGGER lobby_join_open BEFORE INSERT ON game_lobby_members BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM game_sessions s WHERE s.id=NEW.session_id AND s.status='live' AND s.lobby_enabled=1
 AND NOT EXISTS(SELECT 1 FROM game_queue WHERE session_id=s.id AND round_id IS NOT NULL))
 THEN RAISE(ABORT,'This lobby is closed') END;
END;
--> statement-breakpoint
CREATE TRIGGER lobby_members_frozen BEFORE UPDATE ON game_lobby_members
WHEN NEW.session_id<>OLD.session_id OR NEW.user_id<>OLD.user_id OR NEW.joined<>OLD.joined
 OR NOT EXISTS(SELECT 1 FROM game_sessions s WHERE s.id=OLD.session_id AND s.status='live'
 AND NOT EXISTS(SELECT 1 FROM game_queue WHERE session_id=s.id AND round_id IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'Lobby membership is locked after the game starts'); END;
--> statement-breakpoint
CREATE TRIGGER lobby_leave_open BEFORE DELETE ON game_lobby_members
WHEN NOT EXISTS(SELECT 1 FROM game_sessions s WHERE s.id=OLD.session_id AND s.status='live'
 AND NOT EXISTS(SELECT 1 FROM game_queue WHERE session_id=s.id AND round_id IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'Lobby membership is locked after the game starts'); END;
--> statement-breakpoint
CREATE TRIGGER submission_requires_lobby BEFORE INSERT ON submissions
WHEN EXISTS(SELECT 1 FROM game_queue q JOIN game_sessions g ON g.id=q.session_id
 WHERE q.round_id=NEW.round_id AND g.lobby_enabled=1
 AND NOT EXISTS(SELECT 1 FROM game_lobby_members WHERE session_id=g.id AND user_id=NEW.user_id))
BEGIN SELECT RAISE(ABORT,'Join the lobby before the game starts to play'); END;
--> statement-breakpoint
CREATE TRIGGER ballot_requires_lobby BEFORE INSERT ON ballots
WHEN EXISTS(SELECT 1 FROM game_queue q JOIN game_sessions g ON g.id=q.session_id
 WHERE q.round_id=NEW.round_id AND g.lobby_enabled=1
 AND NOT EXISTS(SELECT 1 FROM game_lobby_members WHERE session_id=g.id AND user_id=NEW.user_id))
BEGIN SELECT RAISE(ABORT,'Join the lobby before the game starts to play'); END;
--> statement-breakpoint
CREATE TRIGGER reservation_requires_lobby BEFORE INSERT ON powerup_reservations
WHEN EXISTS(SELECT 1 FROM game_queue q JOIN game_sessions g ON g.id=q.session_id
 WHERE q.round_id=NEW.round_id AND g.lobby_enabled=1
 AND NOT EXISTS(SELECT 1 FROM game_lobby_members WHERE session_id=g.id AND user_id=NEW.user_id))
BEGIN SELECT RAISE(ABORT,'Join the lobby before the game starts to play'); END;
--> statement-breakpoint
CREATE TRIGGER activation_requires_lobby BEFORE INSERT ON activations
WHEN EXISTS(SELECT 1 FROM game_queue q JOIN game_sessions g ON g.id=q.session_id
 WHERE q.round_id=NEW.round_id AND g.lobby_enabled=1
 AND NOT EXISTS(SELECT 1 FROM game_lobby_members WHERE session_id=g.id AND user_id=NEW.user_id))
BEGIN SELECT RAISE(ABORT,'Join the lobby before the game starts to play'); END;
