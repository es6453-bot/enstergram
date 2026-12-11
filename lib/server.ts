import type { GameStatement } from "./database";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { database } from "./database";
import {
  roleFor,
  isStaff,
  requireStaff,
  requireOwner,
  requireActive,
  moderatePlayer,
} from "./access";
import {
  dailyWindow, DEFAULT_SCHEDULE, easternDay, GAME_TIME_ZONE,
  validateDay, validateSchedule,
} from "./time";
import { processResponseImage } from "./response-media";
import { MAX_RESPONSE_IMAGE_BYTES } from "./media-limits";
import { addComment, removeComment, roundCommentPages } from "./comments";
import { roundAwards, roundReactions, setResponseAward, setResponseReaction } from "./response-engagement";
import { liveGameState, liveGameMutation, lobbyMutation, sessionLeaderboard } from "./live-game";
import { safeResponseBorder } from "./response-style";
import { placementAwardStatements } from "./game-rewards";
import {
  socialState,
  socialMutation,
  ensureSocialProfile,
  activityStatement,
  publicProfile,
} from "./social";
import {
  DEFAULTS,
  SHORT_GAME_RULES,
  EFFECTS,
  BALLOT_LABELS,
  Rules,
  phase,
  transform,
  followers,
  words,
  hasLongWord,
  MAX_WORD_CHARACTERS,
  validateRules,
  validateItem,
} from "./rules";
export const db = () => database();
export const stmt = (s: string, ...v: any[]) =>
  db()
    .prepare(s)
    .bind(...v);
export async function all(s: string, ...v: any[]): Promise<any[]> {
  return (await stmt(s, ...v).all()).results;
}
export async function one(s: string, ...v: any[]): Promise<any> {
  return stmt(s, ...v).first();
}
export const id = () => crypto.randomUUID();
function reservePowerup(
  userId: string, roundId: string, itemId: string, revision: number, activationId = id(),
) {
  return stmt(
    `INSERT INTO powerup_reservations(id,user_id,round_id,item_id,catalog_revision,name,parameter,type,created)
     VALUES(?,?,?,?,?,(SELECT name FROM catalog WHERE id=?),(SELECT parameter FROM catalog WHERE id=?),(SELECT effect FROM catalog WHERE id=?),?)`,
    activationId, userId, roundId, itemId, revision, itemId, itemId, itemId, Date.now(),
  );
}

async function closeVotingEarly(roundId: string, ownerId: string) {
  await requireOwner(db(), ownerId);
  let round = await one("SELECT * FROM rounds WHERE id=?", roundId);
  if (!round || round.cancelled) throw new Error("Choose an active voting round.");
  if (!round.finalized && !(await one("SELECT round_id FROM round_closures WHERE round_id=?", roundId))) {
    if (phase(round) !== "VOTING") throw new Error("Choose a round currently open for voting.");
    await stmt(
      `INSERT INTO round_closures(round_id,owner_id,original_ends,closed)
       SELECT id,?,ends,CAST(unixepoch('subsec')*1000 AS INTEGER) FROM rounds
       WHERE id=? AND NOT EXISTS(SELECT 1 FROM round_closures WHERE round_id=?)`,
      ownerId, roundId, roundId,
    ).run();
  }
  round = await one("SELECT * FROM rounds WHERE id=?", roundId);
  await finalize(round);
}
export async function setup(user: {
  userId: string;
  displayName: string;
  githubId?: string;
}) {
  await requireActive(db(), user.userId);
  await db().batch([
    stmt(
      "INSERT OR IGNORE INTO profiles(id,name,role) VALUES(?,?,?)",
      user.userId,
      user.displayName.split("@")[0],
      "player",
    ),
    stmt(
      "INSERT OR IGNORE INTO wallets(user_id,balance) VALUES(?,0)",
      user.userId,
    ),
  ]);
  const profile = await one("SELECT * FROM profiles WHERE id=?", user.userId);
  profile.role = await roleFor(db(), user.userId);
  if (
    profile.role === "owner" &&
    !(await one("SELECT id FROM settings WHERE id=1"))
  )
    await seed(user.userId);
  await initializeLikes();
  await grantStartingLikes(user.userId);
  await ensureSocialProfile(db(), user.userId);
  return profile;
}
export async function grantStartingLikes(userId?: string) {
  const rules = await configuration();
  await stmt(
    `INSERT OR IGNORE INTO ledger(id,user_id,round_id,kind,amount,note,created)
     SELECT 'starting-likes:v1:' || w.user_id,w.user_id,NULL,'starting',?,
       'Starting Likes · welcome to Enstergram',?
     FROM wallets w WHERE (? IS NULL OR w.user_id=?)
       AND NOT EXISTS(SELECT 1 FROM ledger l WHERE l.user_id=w.user_id AND l.kind='starting')`,
    rules.startingLikes,
    Date.now(),
    userId ?? null,
    userId ?? null,
  ).run();
}
export async function initializeLikes() {
  if (await one("SELECT id FROM economy_updates WHERE id='likes-start-v1'"))
    return;
  const now = Date.now();
  await db().batch([
    stmt(
      "UPDATE settings SET data=json_set(data,'$.startingLikes',100),revision=revision+1 WHERE id=1 AND json_type(data,'$.startingLikes') IS NULL",
    ),
    stmt(
      `INSERT OR IGNORE INTO ledger(id,user_id,round_id,kind,amount,note,created)
      SELECT 'starting-likes:v1:' || w.user_id,w.user_id,NULL,'starting',100,
        'Starting Likes · welcome to Enstergram',? FROM wallets w
      WHERE NOT EXISTS(SELECT 1 FROM ledger l WHERE l.user_id=w.user_id AND l.kind='starting')`,
      now,
    ),
    stmt(`UPDATE catalog SET
      name=replace(replace(replace(name,'Clout','Likes'),'CLOUT','LIKES'),'clout','likes'),
      description=replace(replace(replace(description,'Clout','Likes'),'CLOUT','LIKES'),'clout','likes'),
      revision=revision+1
      WHERE instr(lower(name),'clout')>0 OR instr(lower(description),'clout')>0`),
    stmt(
      "INSERT OR IGNORE INTO audit VALUES('economy:likes-start-v1','system','economy_launch',?,?)",
      JSON.stringify({ currency: "Likes", startingGrant: 100 }),
      now,
    ),
    stmt(
      "INSERT OR IGNORE INTO economy_updates(id,created) VALUES('likes-start-v1',?)",
      now,
    ),
  ]);
}
export async function configuration(): Promise<Rules> {
  const stored = JSON.parse(
    (await one("SELECT data FROM settings WHERE id=1"))?.data ||
      JSON.stringify(SHORT_GAME_RULES),
  );
  return {
    ...SHORT_GAME_RULES,
    ...stored,
    schedule: stored.schedule ?? DEFAULT_SCHEDULE,
    votePoints: (stored.votePoints ?? DEFAULTS.votePoints).slice(0, BALLOT_LABELS.length),
  };
}
export async function seed(actor: string) {
  const items = [
    [
      "word-expansion",
      "Word Expansion",
      "A little more room for your next big idea. Raise your chosen submission’s word limit to 15.",
      "Type",
      80,
      "word_limit",
      15,
    ],
    [
      "algorithm-boost",
      "Algorithm Boost",
      "Give a good take a bigger stage. Double your voting points.",
      "Zap",
      200,
      "positive_multiplier",
      2,
    ],
    [
      "brand-deal",
      "Brand Deal",
      "Make your moment count twice. Double eligible Likes rewards in one round.",
      "Briefcase",
      120,
      "clout_multiplier",
      2,
    ],
  ];
  const now = Date.now();
  await db().batch([
    stmt(
      "INSERT OR IGNORE INTO settings(id,data) VALUES(1,?)",
      JSON.stringify(SHORT_GAME_RULES),
    ),
    ...items.map((x) =>
      stmt(
        "INSERT OR IGNORE INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES(?,?,?,?,?,?,?)",
        ...x,
      ),
    ),
    stmt(
      "INSERT OR IGNORE INTO catalog(id,name,description,icon,cost,effect,parameter,placeholder) VALUES('gif-response','GIF Response','Play a GIF or image in place of a text response.','Image',50,'media_response',1,0)",
    ),
    stmt(
      "INSERT OR IGNORE INTO prompts(id,content,state) VALUES('sample-1','Explain why you were fired from your job as a ghost.','draft')",
    ),
    stmt(
      "INSERT OR IGNORE INTO prompts(id,content,state) VALUES('sample-2','Give a terrible product an unexpectedly convincing slogan.','draft')",
    ),
  ]);
  await stmt(
    "INSERT INTO audit VALUES(?,?,?,?,?)",
    id(),
    actor,
    "seed",
    "Placeholder catalog and prompt library",
    now,
  ).run();
}
export async function finalize(r: any) {
  if (r.finalized || r.cancelled) return;
  // SQLite checks deadlines when committing results. Use that same clock for
  // an immediate Owner closure if it lands just ahead of the Node clock.
  if (phase(r) !== "RESULTS" && !(await one(
    "SELECT id FROM rounds WHERE id=? AND cancelled=0 AND ends<=unixepoch('subsec')*1000",
    r.id,
  ))) return;
  const rules: Rules = JSON.parse(r.config);
  const cutover = await one("SELECT created FROM economy_updates WHERE id='positive-ballots-v1'");
  const votePoints = r.ends <= cutover?.created
    ? rules.votePoints
    : rules.votePoints.slice(0, BALLOT_LABELS.length);
  const entries = await all("SELECT * FROM submissions WHERE round_id=?", r.id);
  const ballots = await all(
    "SELECT choices FROM ballots WHERE round_id=?",
    r.id,
  );
  const effects = await all("SELECT * FROM effects WHERE round_id=?", r.id);
  const scores = entries
    .map((s) => {
      const counts = votePoints.map(() => 0);
      for (const b of ballots)
        JSON.parse(b.choices).slice(0, counts.length).forEach((v: string | null, i: number) => {
          if (v === s.id) counts[i]++;
        });
      return {
        ...s,
        ...transform(
          counts,
          votePoints,
          effects.find((e) => e.submission_id === s.id),
        ),
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.counts[0] - a.counts[0] ||
        b.counts[1] - a.counts[1] ||
        b.counts[2] - a.counts[2] ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const receipts = await all("SELECT * FROM receipts WHERE round_id=?", r.id);
  const ops: GameStatement[] = [];
  scores.forEach((s, i) => {
    const f = followers(i + 1, scores.length, rules);
    ops.push(
      stmt(
        "INSERT OR IGNORE INTO results VALUES(?,?,?,?,?,?,?,?,?)",
        s.id,
        r.id,
        s.user_id,
        i + 1,
        s.raw,
        s.bonus,
        s.score,
        f,
        JSON.stringify({
          positive: s.positive,
          negative: s.negative,
          shield: s.shield,
          boost: s.boost,
          counts: s.counts,
        }),
      ),
      stmt(
        "INSERT OR IGNORE INTO follower_awards VALUES(?,?,?,?)",
        `${r.id}:${s.user_id}`,
        s.user_id,
        r.id,
        f,
      ),
    );
  });
  const users = new Set(receipts.map((x) => x.user_id));
  for (const u of users) {
    const rank = scores.findIndex((s) => s.user_id === u);
    const awards = [
      [
        "submission",
        receipts.some((x) => x.user_id === u && x.kind === "submission")
          ? rules.submissionClout
          : 0,
      ],
      [
        "voting",
        receipts.some((x) => x.user_id === u && x.kind === "voting")
          ? rules.votingClout
          : 0,
      ],
      [
        "podium",
        rank >= 0 && rank < 3 && scores.length >= rules.minEntries
          ? rules.podiumClout[rank]
          : 0,
      ],
    ] as [string, number][];
    const effect = effects.find(
      (e) =>
        scores.find((s) => s.id === e.submission_id)?.user_id === u &&
        e.type === "clout_multiplier",
    );
    let base = 0;
    for (const [kind, amount] of awards) {
      base += amount;
      if (amount)
        ops.push(
          stmt(
            "INSERT OR IGNORE INTO ledger VALUES(?,?,?,?,?,?,?)",
            `${r.id}:${u}:${kind}`,
            u,
            r.id,
            kind,
            amount,
            `Round #${r.number} · ${kind}`,
            Date.now(),
          ),
        );
    }
    if (effect && base)
      ops.push(
        stmt(
          "INSERT OR IGNORE INTO ledger VALUES(?,?,?,?,?,?,?)",
          `${r.id}:${u}:brand`,
          u,
          r.id,
          "brand",
          base * (effect.parameter - 1),
          `Round #${r.number} · Brand Deal bonus`,
          Date.now(),
        ),
      );
  }
  ops.push(
    stmt(
      "UPDATE rounds SET finalized=? WHERE id=? AND finalized IS NULL AND cancelled=0 AND ends<=unixepoch('subsec')*1000",
      Date.now(),
      r.id,
    ),
  );
  ops.push(...placementAwardStatements(db(),r.id,JSON.parse(r.config).rewardRules));
  await db().batch(ops);
}
export async function finalizeDueRounds() {
  const rounds = await all(
    "SELECT * FROM rounds WHERE finalized IS NULL AND cancelled=0 AND ends<=? ORDER BY ends",
    Date.now(),
  );
  for (const round of rounds) await finalize(round);
}

export async function nextResultsDeadline() {
  return (await one(
    "SELECT MIN(ends) AS deadline FROM rounds WHERE finalized IS NULL AND cancelled=0",
  ))?.deadline ?? null;
}
export async function state(userId: string) {
  await requireActive(db(), userId);
  const role = await roleFor(db(), userId),
    admin = isStaff(role);
  await finalizeDueRounds();
  const rs = await all("SELECT r.*,q.session_id FROM rounds r LEFT JOIN game_queue q ON q.round_id=r.id ORDER BY r.opens DESC");
  const catalog = await all(
    admin ? "SELECT * FROM catalog" : "SELECT * FROM catalog WHERE enabled=1",
  );
  const inventory = await all(
    "SELECT i.*,c.name,c.description,c.icon,c.image,c.effect,c.parameter,c.enabled,c.cost,c.revision,c.available_from,c.available_until FROM inventory i JOIN catalog c ON c.id=i.item_id WHERE user_id=? AND quantity>0",
    userId,
  );
  const mine = await all(
    "SELECT s.*, m.submission_id IS NOT NULL AS has_media FROM submissions s LEFT JOIN submission_media m ON m.submission_id=s.id WHERE s.user_id=?",
    userId,
  );
  const active = await all(
    `SELECT a.round_id,a.submission_id,e.activation_id,e.name,e.type,e.parameter
     FROM activations a JOIN effects e ON e.activation_id=a.id WHERE a.user_id=?
     UNION ALL SELECT p.round_id,NULL,p.id,p.name,p.type,p.parameter FROM powerup_reservations p
     WHERE p.user_id=? AND NOT EXISTS(SELECT 1 FROM activations WHERE id=p.id)`,
    userId,
    userId,
  );
  const serverNow = Date.now();
  return {
    serverNow,
    liveGame: await liveGameState(db(), admin, userId),
    timeZone: GAME_TIME_ZONE,
    social: await socialState(db(), userId, admin),
    notifications: await all(
      "SELECT id,kind,label FROM achievement_notifications WHERE user_id=? ORDER BY id LIMIT 10",
      userId,
    ),
    dropNotices: await all("SELECT id,name,quantity,round_id FROM powerup_drops WHERE user_id=? AND dismissed=0 ORDER BY created,id LIMIT 10",userId),
    profile: {
      ...(await one("SELECT * FROM profiles WHERE id=?", userId)),
      role,
    },
    wallet: await one("SELECT balance FROM wallets WHERE user_id=?", userId),
    catalog,
    inventory,
    rounds: rs.map((r) => ({
      ...r,
      phase: phase(r, serverNow),
      config: JSON.parse(r.config),
    })),
    mine,
    active,
    ledger: await all(
      "SELECT id,round_id,kind,amount,note,created FROM ledger WHERE user_id=? ORDER BY created DESC LIMIT 100",
      userId,
    ),
    rules: await configuration(),
    prompts: admin
      ? await all(
          "SELECT * FROM prompts WHERE state<>'archived' ORDER BY scheduled DESC",
        )
      : [],
    adminInventory: admin
      ? await all(
          "SELECT i.user_id,i.item_id,i.quantity,c.name FROM inventory i JOIN catalog c ON c.id=i.item_id",
        )
      : [],
    players: admin
      ? await all(
          "SELECT p.id,p.name,COALESCE(s.role,'player') AS role FROM profiles p LEFT JOIN staff_roles s ON s.user_id=p.id",
        )
      : [],
    moderation: admin
      ? await all(
          "SELECT s.user_id,s.reason,s.created,p.name FROM player_suspensions s JOIN profiles p ON p.id=s.user_id ORDER BY s.created DESC",
        )
      : [],
    audit: admin
      ? await all(
          role === "owner"
            ? "SELECT action,payload,created FROM audit ORDER BY created DESC LIMIT 30"
            : "SELECT action,payload,created FROM audit WHERE action NOT LIKE 'admin_%' AND action<>'owner_bootstrap' ORDER BY created DESC LIMIT 30",
        )
      : [],
  };
}
export async function awardFeed(roundId: string, userId: string) {
  await requireStaff(db(), userId);
  const entries = await all(
    `SELECT s.id,s.content,m.submission_id IS NOT NULL AS has_media FROM submissions s
     JOIN rounds r ON r.id=s.round_id LEFT JOIN submission_media m ON m.submission_id=s.id
     WHERE s.round_id=? AND r.cancelled=0 ORDER BY s.id`, roundId,
  );
  const awards = await roundAwards(db(), roundId);
  return { entries: entries.map((s) => ({ ...s, awards: awards.get(s.id) ?? [] })) };
}
async function responseBorders(entries: any[], roundId: string, result = false) {
  const borders = await all("SELECT p.submission_id,p.border FROM submission_presentation p JOIN submissions s ON s.id=p.submission_id WHERE s.round_id=?", roundId);
  const byId = new Map(borders.map((b) => [b.submission_id, b.border]));
  for (const entry of entries) {
    const stored = byId.get(result ? entry.submission_id : entry.id);
    entry.responseBorder = safeResponseBorder(stored ? JSON.parse(stored) : undefined);
  }
}
export async function feed(roundId: string, userId: string, votingOnly = false) {
  await requireActive(db(), userId);
  const r = await one("SELECT * FROM rounds WHERE id=?", roundId);
  if (!r) throw new Error("Round not found.");
  if (phase(r) === "RESULTS") {
    await finalize(r);
    if (votingOnly) return { entries: [] };
    const entries = await all(
      "SELECT s.content,p.name,r.*,e.name AS effect_name,e.type AS effect_type,e.parameter,m.submission_id IS NOT NULL AS has_media FROM results r JOIN submissions s ON s.id=r.submission_id JOIN profiles p ON p.id=r.user_id LEFT JOIN effects e ON e.submission_id=s.id LEFT JOIN submission_media m ON m.submission_id=s.id WHERE r.round_id=? ORDER BY rank",
      roundId,
    );
    const awards = await all(
      "SELECT a.submission_id,a.award FROM response_awards a JOIN results f ON f.submission_id=a.submission_id WHERE f.round_id=?",
      roundId,
    );
    const bySubmission = new Map<string, string[]>();
    for (const award of awards) {
      const list = bySubmission.get(award.submission_id) ?? [];
      list.push(award.award);
      bySubmission.set(award.submission_id, list);
    }
    const profiles = new Map();
    await responseBorders(entries, roundId, true);
    const commentPages = await roundCommentPages(db(), userId, roundId);
    for (const s of entries) {
      if (!profiles.has(s.user_id))
        profiles.set(s.user_id, await publicProfile(db(), s.user_id));
      s.profile = profiles.get(s.user_id);
      s.awards = bySubmission.get(s.submission_id) ?? [];
      s.commentPage = commentPages.get(s.submission_id);
    }
    const session = await one("SELECT session_id FROM game_queue WHERE round_id=?", roundId);
    return {
      round: r,
      entries,
      gameLeaderboard: session ? await sessionLeaderboard(db(), session.session_id) : [],
    };
  }
  if (phase(r) !== "VOTING") return { entries: [] };
  // Voting omits authors, scores and power-up activation details.
  const entries = await all(
    "SELECT s.id,s.content,m.submission_id IS NOT NULL AS has_media FROM submissions s LEFT JOIN submission_media m ON m.submission_id=s.id WHERE s.round_id=? AND s.user_id<>?",
    roundId,
    userId,
  );
  await responseBorders(entries, roundId);
  const shuffled = await Promise.all(
    entries.map(async (s) => ({
      entry: s,
      key: Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(`${userId}:${roundId}:${s.id}`),
          ),
        ),
      )
        .map((v) => v.toString(16).padStart(2, "0"))
        .join(""),
    })),
  );
  shuffled.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const ballot = await one(
    "SELECT choices FROM ballots WHERE round_id=? AND user_id=?",
    roundId,
    userId,
  );
  const reactions = await roundReactions(db(), roundId, userId);
  const awards = await roundAwards(db(), roundId);
  const commentPages = await roundCommentPages(db(), userId, roundId);
  return {
    entries: shuffled.map(({ entry }) => ({
      ...entry,
      ...(awards.has(entry.id) ? { awards: awards.get(entry.id) } : {}),
      ...(reactions.has(entry.id) ? { reactions: reactions.get(entry.id) } : {}),
      ...(commentPages.has(entry.id) ? { commentPage: commentPages.get(entry.id) } : {}),
    })),
    ballot: ballot
      ? { choices: JSON.stringify(JSON.parse(ballot.choices).slice(0, BALLOT_LABELS.length)) }
      : null,
  };
}
export async function submitCommentMedia(form: FormData, userId: string) {
  const file = form.get("image");
  if (!(file instanceof File) || !file.size || file.size > MAX_RESPONSE_IMAGE_BYTES)
    throw new Error("Choose an image up to 2 MB.");
  const media = await processResponseImage(new Uint8Array(await file.arrayBuffer()));
  await addComment(db(), userId, form.get("submissionId"), form.get("content"), media);
}
export async function submitMedia(form: FormData, userId: string) {
  await requireActive(db(), userId);
  const roundId = form.get("roundId"),
    itemId = form.get("itemId"),
    revision = Number(form.get("revision")),
    file = form.get("image");
  if (typeof roundId !== "string" || roundId.length > 100)
    throw new Error("Choose an open round.");
  if (!(file instanceof File) || !file.size || file.size > MAX_RESPONSE_IMAGE_BYTES)
    throw new Error("Choose an image up to 2 MB.");

  const r = await one("SELECT * FROM rounds WHERE id=?", roundId);
  if (!r || phase(r) !== "SUBMISSION")
    throw new Error("Submissions are closed.");
  const active = await one(
    `SELECT a.item_id,e.type FROM activations a JOIN effects e ON a.id=e.activation_id WHERE a.user_id=? AND a.round_id=?
     UNION ALL SELECT item_id,type FROM powerup_reservations WHERE user_id=? AND round_id=?`,
    userId,
    roundId,
    userId,
    roundId,
  );
  if (active && (active.type !== "media_response" || (itemId && active.item_id !== itemId)))
    throw new Error("You already used this round’s activation.");
  if (!active) {
    const item = typeof itemId === "string" && itemId.length <= 100 && await one(
      "SELECT c.effect FROM inventory i JOIN catalog c ON c.id=i.item_id WHERE i.user_id=? AND i.item_id=? AND i.quantity>0 AND c.enabled=1 AND c.revision=?",
      userId,
      itemId,
      revision,
    );
    if (!item || item.effect !== "media_response")
      throw new Error("Choose an available GIF or image power-up from your inventory.");
  }

  const { mime, image } = await processResponseImage(new Uint8Array(await file.arrayBuffer()));
  const now = Date.now();
  const responseId = "(SELECT id FROM submissions WHERE round_id=? AND user_id=?)";
  const operations = [
    stmt(
      "INSERT INTO submissions VALUES(?,?,?,?,?) ON CONFLICT(round_id,user_id) DO UPDATE SET content=excluded.content,updated=excluded.updated",
      id(), roundId, userId, "", now,
    ),
  ];
  if (!active)
    operations.push(stmt(
      `INSERT INTO activations(id,user_id,round_id,submission_id,item_id,created,catalog_revision)
       SELECT ?,?,?,${responseId},?,?,? WHERE NOT EXISTS(
         SELECT 1 FROM activations a JOIN effects e ON e.activation_id=a.id
         WHERE a.user_id=? AND a.round_id=? AND a.item_id=? AND e.type='media_response'
       )`,
      id(), userId, roundId, roundId, userId, itemId, now, revision,
      userId, roundId, itemId,
    ));
  operations.push(
    stmt(
      `INSERT INTO submission_media(submission_id,mime,image) VALUES(${responseId},?,?)
       ON CONFLICT(submission_id) DO UPDATE SET mime=excluded.mime,image=excluded.image`,
      roundId, userId, mime, image,
    ),
    stmt("INSERT OR IGNORE INTO receipts VALUES(?,?,?,?)",
      `${roundId}:${userId}:submission`, userId, roundId, "submission",
    ),
    activityStatement(db(), userId, "submission", roundId, now),
  );
  await db().batch(operations);
}
export async function mutate(action: string, b: any, user: any) {
  const u = user.id,
    now = Date.now();
  await requireActive(db(), u);
  if (action === "refresh") {
    return;
  }
  if (["joinLobby", "leaveLobby", "setLobbyReady"].includes(action)) return lobbyMutation(db(),u,action,b);
  if (action === "dismissPowerupDrop") {
    if (typeof b.id !== "string" || b.id.length>250) throw new Error("Choose a valid drop notification.");
    await stmt("UPDATE powerup_drops SET dismissed=1 WHERE id=? AND user_id=?",b.id,u).run();
    return;
  }
  if (["createGame", "queuePrompt", "removeQueuedPrompt", "moveQueuedPrompt", "startNextPrompt", "endGame", "liveSettings", "rewardSettings"].includes(action)) {
    await requireStaff(db(), u);
    if (action === "startNextPrompt" || action === "endGame") await finalizeDueRounds();
    return liveGameMutation(db(), u, action, b, await configuration());
  }
  if (action === "addComment") return addComment(db(), u, b.submissionId, b.content);
  if (action === "removeComment") return removeComment(db(), u, b.commentId);
  if (action === "dismissAchievement") {
    if (!Number.isSafeInteger(b.notificationId) || b.notificationId < 1)
      throw new Error("Invalid notification.");
    await stmt(
      "DELETE FROM achievement_notifications WHERE user_id=? AND id=?",
      u,
      b.notificationId,
    ).run();
    return;
  }
  if (action === "responseReaction")
    return setResponseReaction(db(), u, b.submissionId, b.reaction, b.enabled);
  if (await socialMutation(db(), action, b, user)) return;
  if (action === "purchase") {
    if (typeof b.key !== "string" || b.key.length > 100)
      throw new Error("A purchase key is required.");
    const activateRoundId = b.activateRoundId;
    if (activateRoundId !== undefined && (typeof activateRoundId !== "string" || !activateRoundId || activateRoundId.length > 100))
      throw new Error("Choose an open prompt for activation.");
    const prior = await one(
      "SELECT * FROM purchases WHERE id=?",
      `${u}:${b.key}`,
    );
    if (prior) {
      if (prior.user_id !== u || prior.item_id !== b.itemId)
        throw new Error("Purchase key conflict.");
      if (activateRoundId && !(await one(
        "SELECT id FROM powerup_reservations WHERE id=? AND round_id=? AND user_id=? AND item_id=?",
        prior.id, activateRoundId, u, b.itemId,
      ))) throw new Error("Purchase key conflict.");
      return;
    }
    try {
      const purchase = stmt(
        "INSERT INTO purchases(id,user_id,item_id,created,catalog_revision) VALUES(?,?,?,?,?)",
        `${u}:${b.key}`,
        u,
        b.itemId,
        now,
        b.revision,
      );
      await db().batch(activateRoundId
        ? [purchase, reservePowerup(u, activateRoundId, b.itemId, b.revision, `${u}:${b.key}`)]
        : [purchase]);
    } catch (error) {
      const done = await one(
        "SELECT user_id,item_id FROM purchases WHERE id=?",
        `${u}:${b.key}`,
      );
      if (!done || done.user_id !== u || done.item_id !== b.itemId) throw error;
      if (activateRoundId && !(await one(
        "SELECT id FROM powerup_reservations WHERE id=? AND round_id=? AND user_id=? AND item_id=?",
        `${u}:${b.key}`, activateRoundId, u, b.itemId,
      ))) throw error;
    }
    return;
  }
  if (action === "submit") {
    const r = await one("SELECT * FROM rounds WHERE id=?", b.roundId);
    if (!r || phase(r) !== "SUBMISSION")
      throw new Error("Submissions are closed.");
    const effect = await one(
      `SELECT parameter FROM effects e JOIN activations a ON a.id=e.activation_id WHERE a.user_id=? AND a.round_id=? AND e.type='word_limit'
       UNION ALL SELECT parameter FROM powerup_reservations WHERE user_id=? AND round_id=? AND type='word_limit'`,
      u,
      r.id,
      u,
      r.id,
    );
    const limit = effect?.parameter || JSON.parse(r.config).wordLimit;
    if (
      typeof b.content !== "string" ||
      !words(b.content) ||
      words(b.content) > limit ||
      b.content.length > 2000
    )
      throw new Error(`Use 1–${limit} words and at most 2,000 characters.`);
    if (hasLongWord(b.content))
      throw new Error(`Each word can have at most ${MAX_WORD_CHARACTERS} characters, including dashes and underscores.`);
    await db().batch([
      stmt(
        "INSERT INTO submissions VALUES(?,?,?,?,?) ON CONFLICT(round_id,user_id) DO UPDATE SET content=excluded.content,updated=excluded.updated",
        id(),
        r.id,
        u,
        b.content.trim(),
        now,
      ),
      stmt(
        "INSERT OR IGNORE INTO receipts VALUES(?,?,?,?)",
        `${r.id}:${u}:submission`,
        u,
        r.id,
        "submission",
      ),
      activityStatement(db(), u, "submission", r.id, now),
    ]);
    return;
  }
  if (action === "activate") {
    const reservation = await one(
      "SELECT item_id FROM powerup_reservations WHERE user_id=? AND round_id=?",
      u, b.roundId,
    );
    if (reservation) {
      if (reservation.item_id === b.itemId) {
        if (b.submissionId && !(await one(
          "SELECT id FROM submissions WHERE id=? AND user_id=? AND round_id=?",
          b.submissionId, u, b.roundId,
        ))) throw new Error("Activation is unavailable, expired, or unauthorized");
        return;
      }
      throw new Error("You already used this round’s activation.");
    }
    const prior = await one(
      "SELECT * FROM activations WHERE user_id=? AND round_id=?",
      u,
      b.roundId,
    );
    if (prior) {
      if (prior.item_id === b.itemId && prior.submission_id === b.submissionId)
        return;
      throw new Error("You already used this round’s activation.");
    }
    const item = await one("SELECT effect FROM catalog WHERE id=?", b.itemId);
    if (!EFFECTS.includes(item?.effect)) throw new Error("This power-up is unavailable.");
    if (b.submissionId && !(await one(
      "SELECT id FROM submissions WHERE id=? AND user_id=? AND round_id=?",
      b.submissionId, u, b.roundId,
    ))) throw new Error("Activation is unavailable, expired, or unauthorized");
    try {
      await reservePowerup(u, b.roundId, b.itemId, b.revision).run();
    } catch (error) {
      const done = await one(
        "SELECT item_id FROM powerup_reservations WHERE user_id=? AND round_id=?",
        u, b.roundId,
      );
      if (done?.item_id !== b.itemId) throw error;
    }
    return;
  }
  if (action === "vote") {
    const r = await one("SELECT * FROM rounds WHERE id=?", b.roundId);
    if (!r || r.finalized || phase(r) !== "VOTING") throw new Error("Voting is closed.");
    if (
      !Array.isArray(b.choices) ||
      (b.choices.length !== 3 && !(b.choices.length === 4 && b.choices[3] === null)) ||
      b.choices.some((v: any) => v !== null && typeof v !== "string")
    )
      throw new Error("Choose up to three favorites.");
    const ranked = b.choices.slice(0, BALLOT_LABELS.length);
    const choices = ranked.filter(Boolean);
    if (!choices.length || new Set(choices).size !== choices.length)
      throw new Error("Select at least one response, with no repeats.");
    for (const sid of choices) {
      const s = await one(
        "SELECT user_id,round_id FROM submissions WHERE id=?",
        sid,
      );
      if (!s || s.round_id !== r.id || s.user_id === u)
        throw new Error("Invalid selection. Self-voting is not allowed.");
    }
    await db().batch([
      stmt(
        "INSERT INTO ballots VALUES(?,?,?,?,?) ON CONFLICT(round_id,user_id) DO UPDATE SET choices=excluded.choices,updated=excluded.updated",
        id(),
        r.id,
        u,
        JSON.stringify(ranked),
        now,
      ),
      stmt(
        "INSERT OR IGNORE INTO receipts VALUES(?,?,?,?)",
        `${r.id}:${u}:voting`,
        u,
        r.id,
        "voting",
      ),
      activityStatement(db(), u, "voting", r.id, now),
    ]);
    return;
  }
  if (action === "closeVotingEarly") {
    if (typeof b.roundId !== "string" || b.roundId.length > 100)
      throw new Error("Choose a voting round.");
    return closeVotingEarly(b.roundId, u);
  }
  await requireStaff(db(), u);
  if (action === "responseAward")
    return setResponseAward(db(), u, b.submissionId, b.award, b.enabled);
  if (action === "moderatePlayer") {
    if (typeof b.suspended !== "boolean")
      throw new Error("Choose suspend or reinstate.");
    await moderatePlayer(db(), u, b.userId, b.suspended, b.reason);
    return;
  }
  const ops: GameStatement[] = [];
  if (action === "seed") {
    await seed(u);
    return;
  } else if (action === "settings") {
    const rules = validateRules(b.rules);
    const schedule = rules.schedule === undefined
      ? (await configuration()).schedule
      : validateSchedule(rules.schedule);
    ops.push(
      stmt(
        "INSERT INTO settings VALUES(1,?,1) ON CONFLICT(id) DO UPDATE SET data=excluded.data,revision=revision+1",
        JSON.stringify({ ...rules, schedule }),
      ),
    );
  } else if (action === "item") {
    const x = validateItem(b.item);
    const it = b.item;
    ops.push(
      stmt(
        "INSERT INTO catalog(id,name,description,icon,image,cost,effect,parameter,enabled,available_from,available_until,placeholder) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,icon=excluded.icon,image=excluded.image,cost=excluded.cost,effect=excluded.effect,parameter=excluded.parameter,enabled=excluded.enabled,available_from=excluded.available_from,available_until=excluded.available_until,placeholder=excluded.placeholder,revision=catalog.revision+1",
        it.id || id(),
        x.name,
        x.description,
        it.icon || "Zap",
        it.image || null,
        x.cost,
        x.effect,
        x.parameter,
        it.enabled ? 1 : 0,
        it.available_from || null,
        it.available_until || null,
        it.placeholder ? 1 : 0,
      ),
    );
  } else if (action === "prompt") {
    if (
      typeof b.content !== "string" ||
      !b.content.trim() ||
      b.content.length > 1000
    )
      throw new Error("Enter a prompt up to 1,000 characters.");
    if (b.scheduled) validateDay(b.scheduled);
    ops.push(
      stmt(
        "INSERT INTO prompts VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET content=excluded.content,scheduled=excluded.scheduled,state=excluded.state,placeholder=excluded.placeholder",
        b.id || id(),
        b.content,
        b.scheduled || null,
        b.scheduled ? "scheduled" : "draft",
        b.placeholder ? 1 : 0,
      ),
    );
  } else if (action === "deletePrompt") {
    ops.push(stmt("UPDATE prompts SET state='archived' WHERE id=?", b.id));
  } else if (action === "publishPrompt" || action === "publishToday") {
    const today = action === "publishToday";
    if (today && (typeof b.content !== "string" || !b.content.trim() || b.content.length > 1000))
      throw new Error("Enter a prompt up to 1,000 characters.");
    const p = today
      ? { id: id(), content: b.content.trim(), placeholder: b.placeholder ? 1 : 0 }
      : await one("SELECT * FROM prompts WHERE id=? AND state<>'archived'", b.id);
    if (!p) throw new Error("Prompt not found.");
    if (p.state === "published") return;
    if (!today && b.mode && b.mode !== "daily" && b.mode !== "test")
      throw new Error("Choose daily scheduling or an explicit test round.");
    const rules = await configuration();
    const window =
      !today && b.mode === "test"
        ? {
            dailyDate: null,
            opens: now,
            closes: now + 120000,
            ends: now + 240000,
          }
        : dailyWindow(today ? easternDay(now) : b.day, rules.schedule);
    const { opens, closes, ends, dailyDate } = window;
    if (dailyDate && dailyDate < easternDay(now))
      throw new Error("Choose today or a future Eastern date.");
    if (today)
      ops.push(stmt(
        "INSERT INTO prompts(id,content,scheduled,state,placeholder) VALUES(?,?,?,'published',?)",
        p.id, p.content, dailyDate, p.placeholder,
      ));
    ops.push(
      stmt(
        "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config,placeholder,prompt_id,daily_date) SELECT ?,COALESCE(MAX(number),0)+1,?,?,?,?,?,?,?,? FROM rounds",
        id(),
        p.content,
        today ? now : Math.max(opens, now),
        closes,
        ends,
        JSON.stringify(rules),
        p.placeholder,
        p.id,
        dailyDate,
      ),
      stmt(
        "UPDATE prompts SET state='published',scheduled=? WHERE id=?",
        dailyDate,
        p.id,
      ),
    );
  } else if (action === "inventory") {
    if (
      !Number.isInteger(b.delta) ||
      Math.abs(b.delta) > 100 ||
      !b.delta ||
      !(await one("SELECT id FROM profiles WHERE id=?", b.userId))
    )
      throw new Error("Choose a player and a nonzero adjustment of up to 100.");
    ops.push(
      stmt(
        "INSERT OR IGNORE INTO inventory VALUES(?,?,?,0)",
        `${b.userId}:${b.itemId}`,
        b.userId,
        b.itemId,
      ),
      stmt(
        "UPDATE inventory SET quantity=quantity+? WHERE user_id=? AND item_id=?",
        b.delta,
        b.userId,
        b.itemId,
      ),
    );
  } else if (action === "grant") {
    if (
      !Number.isInteger(b.amount) ||
      b.amount < 1 ||
      b.amount > 10000 ||
      !b.note?.trim()
    )
      throw new Error("Enter 1–10,000 Likes and an audit reason.");
    ops.push(
      stmt(
        "INSERT INTO ledger VALUES(?,?,NULL,?,?,?,?)",
        id(),
        b.userId,
        "admin",
        b.amount,
        `Admin adjustment: ${b.note.slice(0, 200)}`,
        now,
      ),
    );
  } else if (action === "cancel") {
    ops.push(
      stmt(
        "UPDATE rounds SET cancelled=1 WHERE id=? AND finalized IS NULL AND ends>unixepoch('subsec')*1000",
        b.id,
      ),
    );
  } else throw new Error("Unknown action.");
  ops.push(
    stmt(
      "INSERT INTO audit VALUES(?,?,?,?,?)",
      id(),
      u,
      action,
      JSON.stringify(b),
      now,
    ),
  );
  await db().batch(ops);
}
