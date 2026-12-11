import type { GameDatabase, GameStatement } from "./database";
import { EFFECTS } from "./rules";

export const REWARD_DEFAULTS = { dropsEnabled: true, lowerPercent: 50, quantity: 1, podiumEnabled: true, podiumMinEntries: 2 };
export type RewardRules = typeof REWARD_DEFAULTS;
export async function rewardSettings(db: GameDatabase): Promise<RewardRules> {
  const row = await db.prepare("SELECT data FROM game_reward_settings WHERE id=1").first();
  return { ...REWARD_DEFAULTS, ...(row ? JSON.parse(row.data) : {}) };
}
export function validateRewardRules(value: RewardRules) {
  if (!value || typeof value.dropsEnabled !== "boolean" || typeof value.podiumEnabled !== "boolean" ||
      !Number.isInteger(value.lowerPercent) || value.lowerPercent < 1 || value.lowerPercent > 100 ||
      !Number.isInteger(value.quantity) || value.quantity < 1 || value.quantity > 5 ||
      !Number.isInteger(value.podiumMinEntries) || value.podiumMinEntries < 2 || value.podiumMinEntries > 100)
    throw new Error("Use 1–100% for catch-up positions, 1–5 items, and at least 2 entries for placement honors.");
  return { dropsEnabled: value.dropsEnabled, lowerPercent: value.lowerPercent, quantity: value.quantity,
    podiumEnabled: value.podiumEnabled, podiumMinEntries: value.podiumMinEntries };
}
// The public API rejects shopping; the historical purchase engine remains for old ledger compatibility.
export function assertPlayerAction(action: unknown) {
  if (action === "purchase") throw new Error("The shop is closed. Power-ups now arrive as free catch-up drops.");
}
export async function catchupDropStatements(db: GameDatabase, sessionId: string, roundId: string, rules: RewardRules): Promise<GameStatement[]> {
  if (!rules.dropsEnabled) return [];
  const previous = await db.prepare(`SELECT r.id FROM rounds r JOIN game_queue q ON q.round_id=r.id
    WHERE q.session_id=? AND r.finalized IS NOT NULL AND r.cancelled=0 ORDER BY r.opens DESC,r.id DESC LIMIT 1`).bind(sessionId).first();
  if (!previous) return [];
  const standings = (await db.prepare(`WITH totals AS (
    SELECT f.user_id,SUM(f.score) AS score FROM results f JOIN rounds r ON r.id=f.round_id JOIN game_queue q ON q.round_id=r.id
    WHERE q.session_id=? AND r.finalized IS NOT NULL AND r.cancelled=0 GROUP BY f.user_id
  ) SELECT *,RANK() OVER(ORDER BY score DESC) AS place,COUNT(*) OVER() AS total,MAX(score) OVER() AS leader FROM totals`).bind(sessionId).all()).results;
  const catalog = (await db.prepare(`SELECT id,name,revision,effect FROM catalog WHERE enabled=1
    AND (available_from IS NULL OR available_from<=unixepoch('subsec')*1000)
    AND (available_until IS NULL OR available_until>unixepoch('subsec')*1000) ORDER BY id`).all()).results.filter((c) => EFFECTS.includes(c.effect));
  if (!catalog.length) return [];
  const previousPlayers = new Set((await db.prepare("SELECT user_id FROM results WHERE round_id=?").bind(previous.id).all()).results.map((r) => r.user_id));
  const statements: GameStatement[] = [];
  for (const player of standings) {
    if (player.total < 2 || player.score >= player.leader || player.place <= Math.ceil(player.total * (1-rules.lowerPercent/100)) || !previousPlayers.has(player.user_id)) continue;
    if (await db.prepare("SELECT user_id FROM player_suspensions WHERE user_id=?").bind(player.user_id).first()) continue;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${roundId}:${player.user_id}`)));
    const index = new DataView(digest.buffer).getUint32(0) % catalog.length;
    const item = catalog[index];
    statements.push(db.prepare(`INSERT OR IGNORE INTO powerup_drops(id,user_id,round_id,source_round_id,item_id,quantity,name,catalog_revision,place,score,rules,created)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE EXISTS(SELECT 1 FROM rounds r JOIN game_queue q ON q.round_id=r.id WHERE r.id=? AND q.session_id=? AND r.cancelled=0)
      AND EXISTS(SELECT 1 FROM catalog WHERE id=? AND revision=? AND enabled=1
        AND (available_from IS NULL OR available_from<=unixepoch('subsec')*1000)
        AND (available_until IS NULL OR available_until>unixepoch('subsec')*1000))`)
      .bind(`${roundId}:${player.user_id}`,player.user_id,roundId,previous.id,item.id,rules.quantity,item.name,item.revision,player.place,player.score,JSON.stringify(rules),roundId,sessionId,item.id,item.revision));
  }
  return statements;
}
export function placementAwardStatements(db: GameDatabase, roundId: string, rules?: RewardRules) {
  if (!rules?.podiumEnabled) return [];
  return [db.prepare(`INSERT OR IGNORE INTO cosmetic_ownership(user_id,item_id,source,earned)
    SELECT f.user_id,c.id,'placement:'||f.round_id,CAST(unixepoch('subsec')*1000 AS INTEGER)
    FROM results f JOIN rounds r ON r.id=f.round_id JOIN cosmetics c ON c.enabled=1
    WHERE f.round_id=? AND r.finalized IS NOT NULL AND r.cancelled=0 AND r.ends<=unixepoch('subsec')*1000
    AND f.score>0 AND ((c.unlock_type='round_placement' AND c.unlock_value=f.rank) OR (c.unlock_type='round_winner' AND f.rank=1))
    AND (SELECT COUNT(*) FROM results WHERE round_id=f.round_id)>=?`)
    .bind(roundId,rules.podiumMinEntries)];
}
