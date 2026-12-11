CREATE TABLE `progress_reset_archives` (
	`id` text PRIMARY KEY NOT NULL,
	`actor` text NOT NULL,
	`snapshot` blob NOT NULL,
	`checksum` text NOT NULL,
	`summary` text NOT NULL,
	`created` integer NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER reset_archive_no_update BEFORE UPDATE ON progress_reset_archives BEGIN SELECT RAISE(ABORT,'Reset archives are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER reset_archive_no_delete BEFORE DELETE ON progress_reset_archives BEGIN SELECT RAISE(ABORT,'Reset archives are immutable'); END;
--> statement-breakpoint
UPDATE settings SET data=json_set(data,
 '$.startingLikes',100,'$.submissionClout',5,'$.votingClout',5,'$.podiumClout',json('[15,10,5]'),
 '$.votePoints',json('[5,3,1]'),'$.followers',json('[100,70,50,35,25,15,10]'),
 '$.followerBands',json('[0.4,0.7]')),revision=revision+1 WHERE id=1;
--> statement-breakpoint
WITH ordered AS (
 SELECT id,ROW_NUMBER() OVER(ORDER BY threshold,sort_order,id)-1 AS n,COUNT(*) OVER() AS total FROM tiers
) UPDATE tiers SET threshold=(SELECT CASE WHEN n=0 THEN 0 ELSE MAX(5,CAST(ROUND(120.0*n*n/MAX(1,(total-1)*(total-1))) AS INTEGER)*5) END FROM ordered WHERE ordered.id=tiers.id);
--> statement-breakpoint
UPDATE cosmetics SET unlock_type='round_participation',
 description='Complete '||unlock_value||' prompts to unlock this cosmetic. Submitting an official response counts once after results publish.',revision=revision+1
 WHERE unlock_type='participation';
--> statement-breakpoint
INSERT INTO economy_updates VALUES('short-game-balance-v1',CAST(unixepoch('subsec')*1000 AS INTEGER));
--> statement-breakpoint
INSERT INTO audit VALUES('economy:short-game-balance-v1','system','short_game_balance',
 '{"players":"10-12","rounds":"5-7","votes":[5,3,1],"followers":[100,70,50,35,25,15,10],"tierCeiling":600,"participation":"completed prompts"}',CAST(unixepoch('subsec')*1000 AS INTEGER));
