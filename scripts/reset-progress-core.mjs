import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

const quote = (name) => `"${name.replaceAll('"', '""')}"`;
// Explicit allowlist: identities, roles, content, appearance, security state, and audit survive.
export const PROGRESS_TABLES = [
  "achievement_notifications", "response_reactions", "response_awards", "response_comments",
  "submission_media", "submission_presentation", "powerup_drops", "effects", "activations",
  "powerup_reservations", "results", "daily_activity", "receipts", "ballots",
  "follower_awards", "ledger", "purchases", "inventory", "submissions", "round_closures",
  "game_lobby_members", "game_queue", "rounds", "game_sessions", "equipped_cosmetics",
  "cosmetic_ownership", "tier_awards", "streak_days", "freeze_grants", "streak_state",
];

export async function resetProgress(client, { resetId, actor, backup }) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(resetId || "") || typeof backup !== "function")
    throw new Error("A named reset and private backup destination are required.");
  const tx = await client.transaction("write");
  try {
    const owner = await tx.execute({
      sql: `SELECT r.user_id FROM staff_roles r JOIN auth_identities i ON i.user_id=r.user_id
        AND i.provider='google' AND i.subject=r.google_subject WHERE r.user_id=? AND r.role='owner'`,
      args: [actor],
    });
    if (!owner.rows.length) throw new Error("Only a verified Owner may reset progress.");
    const prior = await tx.execute({ sql: "SELECT summary FROM progress_reset_archives WHERE id=?", args: [resetId] });
    if (prior.rows.length) { await tx.commit(); return { ...JSON.parse(prior.rows[0].summary), alreadyApplied: true }; }
    const created = Date.now(), tables = {};
    for (const name of PROGRESS_TABLES) tables[name] = (await tx.execute(`SELECT * FROM ${quote(name)}`)).rows;
    const profiles = (await tx.execute("SELECT id,followers FROM profiles ORDER BY id")).rows;
    const wallets = (await tx.execute("SELECT * FROM wallets ORDER BY user_id")).rows;
    const startingLikes = JSON.parse((await tx.execute("SELECT data FROM settings WHERE id=1")).rows[0].data).startingLikes;
    if (!Number.isSafeInteger(startingLikes) || startingLikes < 0) throw new Error("Invalid starting balance.");
    const summary = { resetId, players: profiles.length, startingLikes, counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])) };
    const snapshot = gzipSync(JSON.stringify({ format: "enstergram-progress-reset-v1", created, profiles, wallets, tables },
      (_, value) => value instanceof ArrayBuffer ? { binary: Buffer.from(value).toString("base64") } : value));
    const checksum = createHash("sha256").update(snapshot).digest("hex");
    // Backup failure aborts before any progress changes. Archive and reset commit together.
    await backup(snapshot, { resetId, checksum });
    await tx.execute({ sql: "INSERT INTO progress_reset_archives VALUES(?,?,?,?,?,?)", args: [resetId,actor,snapshot,checksum,JSON.stringify(summary),created] });
    // Preserve unsaved prompt text from the discarded game queue in the prompt library.
    await tx.execute(`INSERT OR IGNORE INTO prompts(id,content,state,placeholder)
      SELECT 'reset-queue:'||id,prompt,'draft',0 FROM game_queue WHERE prompt_id IS NULL AND removed=0`);
    const triggers = (await tx.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name")).rows;
    // Immutable originals live in the private archive. Suspend guards only inside this write transaction.
    for (const trigger of triggers) await tx.execute(`DROP TRIGGER ${quote(trigger.name)}`);
    for (const name of PROGRESS_TABLES) await tx.execute(`DELETE FROM ${quote(name)}`);
    await tx.execute("UPDATE profiles SET followers=0");
    await tx.execute("UPDATE wallets SET balance=0");
    await tx.execute("INSERT OR IGNORE INTO wallets(user_id,balance) SELECT id,0 FROM profiles");
    for (const trigger of triggers) await tx.execute(trigger.sql);
    await tx.execute({
      sql: `INSERT INTO ledger(id,user_id,round_id,kind,amount,note,created)
        SELECT 'reset:'||?||':'||id,id,NULL,'starting',?,'Starting Likes · new game progress',? FROM profiles`,
      args: [resetId, startingLikes, created],
    });
    await tx.execute({ sql: "INSERT INTO audit VALUES(?,?,?,?,?)", args: [`reset:${resetId}`,actor,"progress_reset",JSON.stringify({ ...summary,checksum }),created] });
    if ((await tx.execute("PRAGMA foreign_key_check")).rows.length) throw new Error("Reset failed foreign-key integrity.");
    const invalid = await tx.execute(`SELECT w.user_id FROM wallets w LEFT JOIN ledger l ON l.user_id=w.user_id
      GROUP BY w.user_id HAVING w.balance<>COALESCE(SUM(l.amount),0) OR w.balance<>${startingLikes}`);
    if (invalid.rows.length) throw new Error("Reset failed balance conservation.");
    await tx.commit();
    return { ...summary, alreadyApplied: false };
  } catch (error) {
    if (!tx.closed) await tx.rollback();
    throw error;
  } finally { tx.close(); }
}
