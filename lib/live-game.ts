import type { GameDatabase } from "./database";
import { requireActive, requireStaff } from "./access";
import { publicProfile } from "./social";
import { rewardSettings, validateRewardRules, catchupDropStatements } from "./game-rewards";

export const LIVE_DEFAULTS = { submission_seconds: 120, voting_seconds: 60 };
export async function liveSettings(db: GameDatabase) {
  return await db.prepare("SELECT submission_seconds,voting_seconds FROM game_session_settings WHERE id=1").first() ?? LIVE_DEFAULTS;
}
export async function liveGameState(db: GameDatabase, staff: boolean, userId: string) {
  const session = await db.prepare("SELECT * FROM game_sessions ORDER BY (status='live') DESC,created DESC,id DESC LIMIT 1").first();
  if (!session) return { session: null, queue: [], leaderboard: [], lobby: null, settings: await liveSettings(db), rewardRules: await rewardSettings(db) };
  const queue = (await db.prepare(
    `SELECT q.id,q.position,q.round_id,r.finalized,r.cancelled${staff ? ",q.prompt,q.prompt_id" : ""}
     FROM game_queue q LEFT JOIN rounds r ON r.id=q.round_id
     WHERE q.session_id=? AND q.removed=0 ORDER BY q.position,q.id`,
  ).bind(session.id).all()).results;
  const members = (await db.prepare(
    `SELECT m.user_id,m.ready FROM game_lobby_members m WHERE m.session_id=?
     AND NOT EXISTS(SELECT 1 FROM player_suspensions WHERE user_id=m.user_id) ORDER BY m.joined,m.user_id`,
  ).bind(session.id).all()).results;
  const roster = await Promise.all(members.map(async (m) => {
    const profile = await publicProfile(db, m.user_id);
    return { name: profile.name, avatar: profile.appearance.avatar, honors: profile.honors, ready: !!m.ready, own: m.user_id === userId };
  }));
  const started = queue.some((q) => q.round_id);
  const lobby = {
    open: session.status === "live" && !!session.lobby_enabled && !started,
    started, members: roster, joined: roster.some((m) => m.own),
    ready: roster.some((m) => m.own && m.ready),
    allReady: roster.length > 0 && roster.every((m) => m.ready),
  };
  return { session, queue, lobby, leaderboard: await sessionLeaderboard(db, session.id), settings: await liveSettings(db), rewardRules: await rewardSettings(db) };
}
export async function lobbyMutation(db: GameDatabase, userId: string, action: string, b: Record<string, unknown>) {
  await requireActive(db, userId);
  const open = `SELECT id FROM game_sessions WHERE id=? AND status='live' AND lobby_enabled=1
    AND NOT EXISTS(SELECT 1 FROM game_queue WHERE session_id=game_sessions.id AND round_id IS NOT NULL)`;
  if (typeof b.sessionId !== "string" || !(await db.prepare(open).bind(b.sessionId).first()))
    throw new Error("This lobby is closed. Join the next game before it starts.");
  if (action === "joinLobby") {
    await db.prepare(`INSERT OR IGNORE INTO game_lobby_members(session_id,user_id,joined,ready)
      SELECT id,?,CAST(unixepoch('subsec')*1000 AS INTEGER),0 FROM (${open})`).bind(userId,b.sessionId).run();
    if (!(await db.prepare("SELECT user_id FROM game_lobby_members WHERE session_id=? AND user_id=?").bind(b.sessionId,userId).first()))
      throw new Error("This lobby has closed.");
  } else if (action === "leaveLobby") {
    await db.prepare(`DELETE FROM game_lobby_members WHERE session_id IN (${open}) AND user_id=?`).bind(b.sessionId,userId).run();
    if (await db.prepare("SELECT user_id FROM game_lobby_members WHERE session_id=? AND user_id=?").bind(b.sessionId,userId).first())
      throw new Error("The game has started. Your place is locked for this game.");
  } else if (action === "setLobbyReady") {
    if (typeof b.ready !== "boolean") throw new Error("Choose ready or not ready.");
    const changed = await db.prepare(`UPDATE game_lobby_members SET ready=? WHERE session_id IN (${open}) AND user_id=?`).bind(b.ready?1:0,b.sessionId,userId).run();
    if (!changed.changes) throw new Error("Join the open lobby before marking yourself ready.");
  } else throw new Error("Choose a valid lobby action.");
}
export async function sessionLeaderboard(db: GameDatabase, sessionId: string) {
  const scores = (await db.prepare(
    `SELECT f.user_id,SUM(f.score) AS score,COUNT(*) AS played,SUM(f.rank=1) AS wins
     FROM results f JOIN rounds r ON r.id=f.round_id JOIN game_queue q ON q.round_id=r.id
     WHERE q.session_id=? AND r.cancelled=0 AND r.finalized IS NOT NULL
     AND r.ends<=unixepoch('subsec')*1000 GROUP BY f.user_id ORDER BY score DESC,f.user_id`,
  ).bind(sessionId).all()).results;
  let rank = 0;
  let previous: number | undefined;
  return Promise.all(scores.map(async (row, index) => {
    if (row.score !== previous) rank = index + 1;
    previous = row.score;
    return { rank, score: row.score, played: row.played, wins: row.wins, profile: await publicProfile(db, row.user_id) };
  }));
}
export async function liveGameMutation(db: GameDatabase, userId: string, action: string, b: Record<string, unknown>, rules: object) {
  await requireStaff(db, userId);
  const stmt = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).bind(...args);
  const session = await db.prepare("SELECT * FROM game_sessions WHERE status='live'").first();
  if (action === "createGame") {
    if (session) return;
    const name = typeof b.name === "string" ? b.name.trim() : "Live game";
    if (!name || name.length > 80) throw new Error("Name your game in 80 characters or fewer.");
    await stmt("INSERT OR IGNORE INTO game_sessions(id,name,created,lobby_enabled) VALUES(?,?,?,1)", crypto.randomUUID(), name, Date.now()).run();
    return;
  }
  if (action === "liveSettings") {
    const values = [b.submission_seconds, b.voting_seconds];
    if (values.some((v) => !Number.isInteger(v) || Number(v) < 10 || Number(v) > 1800))
      throw new Error("Use whole durations between 10 and 1,800 seconds.");
    await stmt("INSERT INTO game_session_settings VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET submission_seconds=excluded.submission_seconds,voting_seconds=excluded.voting_seconds", Number(values[0]), Number(values[1])).run();
    return;
  }
  if (action === "rewardSettings") {
    const rules = validateRewardRules(b.rules as Parameters<typeof validateRewardRules>[0]);
    await db.batch([
      stmt("INSERT INTO game_reward_settings VALUES(1,?,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data,revision=revision+1",JSON.stringify(rules)),
      stmt("INSERT INTO audit VALUES(?,?,?,?,?)",crypto.randomUUID(),userId,"reward_settings",JSON.stringify(rules),Date.now()),
    ]);
    return;
  }
  if (!session || b.sessionId !== session.id) throw new Error("Refresh to manage the current live game.");
  if (action === "queuePrompt") {
    if (typeof b.key !== "string" || !/^[\w-]{1,100}$/.test(b.key)) throw new Error("Refresh and queue the prompt again.");
    const saved = typeof b.promptId === "string" ? await stmt("SELECT * FROM prompts WHERE id=? AND state<>'archived'", b.promptId).first() : null;
    const prompt = saved?.content ?? (typeof b.content === "string" ? b.content.trim() : "");
    if (!prompt || prompt.length > 1000) throw new Error("Enter a prompt up to 1,000 characters.");
    await stmt(`INSERT OR IGNORE INTO game_queue(id,session_id,prompt_id,prompt,position)
      SELECT ?,?,?,?,COALESCE(MAX(position),0)+1 FROM game_queue WHERE session_id=?`,
      `${session.id}:${b.key}`, session.id, saved?.id ?? null, prompt, session.id).run();
    return;
  }
  const item = typeof b.queueId === "string" ? await stmt("SELECT * FROM game_queue WHERE id=? AND session_id=? AND removed=0", b.queueId, session.id).first() : null;
  if (action === "removeQueuedPrompt" || action === "moveQueuedPrompt") {
    if (!item || item.round_id) throw new Error("Only waiting prompts can be changed.");
    if (action === "removeQueuedPrompt") await stmt("UPDATE game_queue SET removed=1 WHERE id=? AND round_id IS NULL", item.id).run();
    else {
      if (b.direction !== "up" && b.direction !== "down") throw new Error("Choose up or down.");
      const ordered = (await stmt("SELECT id FROM game_queue WHERE session_id=? AND round_id IS NULL AND removed=0 ORDER BY position,id", session.id).all()).results;
      const from = ordered.findIndex((q) => q.id === item.id), to = from + (b.direction === "up" ? -1 : 1);
      if (to < 0 || to >= ordered.length) return;
      [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
      await db.batch(ordered.map((q, i) => stmt("UPDATE game_queue SET position=? WHERE id=? AND round_id IS NULL", i + 1, q.id)));
    }
    return;
  }
  const idle = `NOT EXISTS(SELECT 1 FROM rounds WHERE cancelled=0 AND finalized IS NULL AND opens<=unixepoch('subsec')*1000)`;
  if (action === "endGame") {
    if (!(await stmt(`SELECT id FROM game_sessions WHERE id=? AND ${idle}`, session.id).first())) throw new Error("Finish the current round before ending the game.");
    const ended = await stmt(`UPDATE game_sessions SET status='ended',ended=? WHERE id=? AND ${idle}`, Date.now(), session.id).run();
    if (!ended.changes) throw new Error("Finish the current round before ending the game.");
    return;
  }
  if (action !== "startNextPrompt" || !item) throw new Error("Choose a queued prompt.");
  if (item.round_id) return; // A retry targets the same queue entry, never the next one.
  const durations = await liveSettings(db);
  const roundId = `live:${item.id}`;
  const rewards = await rewardSettings(db);
  const drops = await catchupDropStatements(db,session.id,roundId,rewards);
  const ready = `(s.lobby_enabled=0 OR EXISTS(SELECT 1 FROM game_queue WHERE session_id=s.id AND round_id IS NOT NULL)
    OR (EXISTS(SELECT 1 FROM game_lobby_members m WHERE m.session_id=s.id AND NOT EXISTS(SELECT 1 FROM player_suspensions WHERE user_id=m.user_id))
      AND NOT EXISTS(SELECT 1 FROM game_lobby_members m WHERE m.session_id=s.id AND m.ready=0 AND NOT EXISTS(SELECT 1 FROM player_suspensions WHERE user_id=m.user_id))))`;
  await db.batch([
    stmt(`INSERT OR IGNORE INTO rounds(id,number,prompt,opens,closes,ends,config,placeholder)
      SELECT ?,COALESCE((SELECT MAX(number) FROM rounds),0)+1,q.prompt,
        CAST(unixepoch('subsec')*1000 AS INTEGER),
        CAST(unixepoch('subsec')*1000 AS INTEGER)+?,CAST(unixepoch('subsec')*1000 AS INTEGER)+?,?,0
      FROM game_queue q JOIN game_sessions s ON s.id=q.session_id
      WHERE q.id=? AND q.round_id IS NULL AND q.removed=0 AND s.status='live' AND ${idle} AND ${ready}
      AND q.id=(SELECT id FROM game_queue WHERE session_id=s.id AND round_id IS NULL AND removed=0 ORDER BY position,id LIMIT 1)`,
      roundId, durations.submission_seconds * 1000, (durations.submission_seconds + durations.voting_seconds) * 1000,
      JSON.stringify({ ...rules, liveDurations: durations, rewardRules: rewards }), item.id),
    stmt("UPDATE game_queue SET round_id=? WHERE id=? AND round_id IS NULL AND EXISTS(SELECT 1 FROM rounds WHERE id=?)", roundId, item.id, roundId),
    ...drops,
    stmt("INSERT OR IGNORE INTO audit SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM rounds WHERE id=?)", `start:${item.id}`, userId, "start_live_prompt", JSON.stringify({ sessionId: session.id, queueId: item.id }), Date.now(), roundId),
  ]);
  if (!(await stmt("SELECT round_id FROM game_queue WHERE id=? AND round_id=?", item.id, roundId).first()))
    throw new Error("Finish the current round and make sure all joined players are ready, then start the first waiting prompt.");
}
