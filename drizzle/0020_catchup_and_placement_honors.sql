CREATE TABLE `game_reward_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`data` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `powerup_drops` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`round_id` text NOT NULL,
	`source_round_id` text NOT NULL,
	`item_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`name` text NOT NULL,
	`catalog_revision` integer NOT NULL,
	`place` integer NOT NULL,
	`score` integer NOT NULL,
	`rules` text NOT NULL,
	`created` integer NOT NULL,
	`dismissed` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`round_id`) REFERENCES `rounds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_round_id`) REFERENCES `rounds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`item_id`) REFERENCES `catalog`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "drop_quantity" CHECK("powerup_drops"."quantity" BETWEEN 1 AND 5),
	CONSTRAINT "drop_dismissed" CHECK("powerup_drops"."dismissed" IN (0,1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_catchup_drop` ON `powerup_drops` (`round_id`,`user_id`);
--> statement-breakpoint
INSERT INTO game_reward_settings VALUES(1,'{"dropsEnabled":true,"lowerPercent":50,"quantity":1,"podiumEnabled":true,"podiumMinEntries":2}',1);
--> statement-breakpoint
CREATE TRIGGER catchup_drop_validate BEFORE INSERT ON powerup_drops BEGIN
 SELECT CASE WHEN NOT EXISTS(
   SELECT 1 FROM game_queue q JOIN game_queue p ON p.session_id=q.session_id JOIN rounds r ON r.id=p.round_id
   JOIN results f ON f.round_id=r.id AND f.user_id=NEW.user_id
   WHERE q.round_id=NEW.round_id AND p.round_id=NEW.source_round_id AND r.finalized IS NOT NULL AND r.cancelled=0
 ) THEN RAISE(ABORT,'A catch-up drop requires a completed response in this game') END;
END;
--> statement-breakpoint
CREATE TRIGGER catchup_drop_inventory AFTER INSERT ON powerup_drops BEGIN
 INSERT INTO inventory(id,user_id,item_id,quantity) VALUES('drop:'||NEW.user_id||':'||NEW.item_id,NEW.user_id,NEW.item_id,NEW.quantity)
 ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=quantity+NEW.quantity;
END;
--> statement-breakpoint
CREATE TRIGGER catchup_drop_immutable BEFORE UPDATE ON powerup_drops
WHEN NEW.id<>OLD.id OR NEW.user_id<>OLD.user_id OR NEW.round_id<>OLD.round_id OR NEW.source_round_id<>OLD.source_round_id
 OR NEW.item_id<>OLD.item_id OR NEW.quantity<>OLD.quantity OR NEW.name<>OLD.name OR NEW.catalog_revision<>OLD.catalog_revision
 OR NEW.place<>OLD.place OR NEW.score<>OLD.score OR NEW.rules<>OLD.rules OR NEW.created<>OLD.created OR NEW.dismissed<OLD.dismissed
BEGIN SELECT RAISE(ABORT,'Catch-up drop records are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER catchup_drop_no_delete BEFORE DELETE ON powerup_drops BEGIN SELECT RAISE(ABORT,'Catch-up drop records are immutable'); END;
--> statement-breakpoint
INSERT OR IGNORE INTO cosmetics(id,name,description,kind,effect,params,icon,enabled,unlock_type,unlock_value,placeholder) VALUES
 ('silver-response','Silver Response','Finish second with a positive score in an eligible prompt.','badge','emblem','{"primary":"#c0cee7","secondary":"#191726","accent":"#c0cee7","size":3,"speed":4,"opacity":20}','🥈',1,'round_placement',2,0),
 ('bronze-response','Podium Response','Finish third with a positive score in an eligible prompt.','badge','emblem','{"primary":"#e9ad80","secondary":"#191726","accent":"#e9ad80","size":3,"speed":4,"opacity":20}','🥉',1,'round_placement',3,0),
 ('prompt-winner-title','Prompt Winner','Finish first with a positive score in an eligible prompt.','title','label','{"primary":"#ffd36e","secondary":"#191726","accent":"#ffd36e","size":3,"speed":4,"opacity":20}','👑',1,'round_placement',1,0);
