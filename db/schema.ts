import {
  sqliteTable,
  text,
  integer,
  blob,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
export const profiles = sqliteTable("profiles", {
  id: text().primaryKey(),
  name: text().notNull(),
  role: text().notNull().default("player"),
  followers: integer().notNull().default(0),
});
// Private recovery archive; never included in player or administrator API projections.
export const progressResetArchives = sqliteTable("progress_reset_archives", {
  id: text().primaryKey(),
  actor: text().notNull(),
  snapshot: blob({ mode: "buffer" }).notNull(),
  checksum: text().notNull(),
  summary: text().notNull(),
  created: integer().notNull(),
});
export const authIdentities = sqliteTable(
  "auth_identities",
  {
    provider: text().notNull(),
    subject: text().notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    created: integer().notNull(),
  },
  (t) => [
    uniqueIndex("one_oauth_identity").on(t.provider, t.subject),
    uniqueIndex("one_provider_per_profile").on(t.userId, t.provider),
  ],
);
export const authUsers = sqliteTable(
  "auth_users",
  {
    id: text()
      .primaryKey()
      .references(() => profiles.id),
    name: text(),
    email: text(),
    emailVerified: integer("email_verified"),
    image: text(),
  },
  (t) => [uniqueIndex("auth_user_email").on(sql`lower(${t.email})`)],
);
export const playerHandles = sqliteTable(
  "player_handles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => profiles.id),
    username: text().notNull(),
    onboarded: integer().notNull().default(0),
  },
  (t) => [
    uniqueIndex("unique_player_username").on(sql`lower(${t.username})`),
    check("onboarding_state", sql`${t.onboarded} IN (0,1)`),
  ],
);
export const authVerificationTokens = sqliteTable(
  "auth_verification_tokens",
  {
    identifier: text().notNull(),
    token: text().notNull(),
    expires: integer().notNull(),
  },
  (t) => [uniqueIndex("unique_auth_verification").on(t.identifier, t.token)],
);
export const authLinkTokens = sqliteTable("auth_link_tokens", {
  token: text().primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => profiles.id),
  email: text().notNull(),
  expires: integer().notNull(),
});
export const authRateLimits = sqliteTable("auth_rate_limits", {
  key: text().primaryKey(),
  count: integer().notNull(),
  expires: integer().notNull(),
});
export const googleAccounts = sqliteTable(
  "google_accounts",
  {
    subject: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    email: text().notNull(),
    verifiedAt: integer("verified_at").notNull(),
  },
  (t) => [
    uniqueIndex("one_google_account_per_player").on(t.userId),
    uniqueIndex("google_verified_email").on(sql`lower(${t.email})`),
  ],
);
export const staffRoles = sqliteTable(
  "staff_roles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => profiles.id),
    role: text().notNull(),
    googleSubject: text("google_subject")
      .notNull()
      .references(() => googleAccounts.subject),
    grantedBy: text("granted_by")
      .notNull()
      .references(() => profiles.id),
    created: integer().notNull(),
  },
  (t) => [
    uniqueIndex("one_role_per_google_account").on(t.googleSubject),
    check("staff_role_type", sql`${t.role} IN ('owner','admin')`),
  ],
);
export const adminInvitations = sqliteTable(
  "admin_invitations",
  {
    id: text().primaryKey(),
    email: text().notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => profiles.id),
    created: integer().notNull(),
    status: text().notNull().default("pending"),
    acceptedUser: text("accepted_user").references(() => profiles.id),
    acceptedSubject: text("accepted_subject"),
    resolved: integer(),
  },
  (t) => [
    uniqueIndex("one_pending_admin_invitation")
      .on(sql`lower(${t.email})`)
      .where(sql`${t.status}='pending'`),
    check(
      "invitation_status",
      sql`${t.status} IN ('pending','accepted','cancelled')`,
    ),
  ],
);
export const playerSuspensions = sqliteTable("player_suspensions", {
  userId: text("user_id")
    .primaryKey()
    .references(() => profiles.id),
  reason: text().notNull(),
  actor: text()
    .notNull()
    .references(() => profiles.id),
  created: integer().notNull(),
});
export const settings = sqliteTable("settings", {
  id: integer().primaryKey(),
  data: text().notNull(),
  revision: integer().notNull().default(1),
});
export const prompts = sqliteTable("prompts", {
  id: text().primaryKey(),
  content: text().notNull(),
  scheduled: text(),
  state: text().notNull().default("draft"),
  placeholder: integer().notNull().default(1),
});
export const rounds = sqliteTable(
  "rounds",
  {
    id: text().primaryKey(),
    promptId: text("prompt_id").references(() => prompts.id),
    dailyDate: text("daily_date"),
    number: integer().notNull(),
    prompt: text().notNull(),
    opens: integer().notNull(),
    closes: integer().notNull(),
    ends: integer().notNull(),
    cancelled: integer().notNull().default(0),
    finalized: integer(),
    config: text().notNull(),
    placeholder: integer().notNull().default(1),
  },
  (t) => [
    uniqueIndex("one_prompt_round").on(t.promptId),
    uniqueIndex("one_daily_round")
      .on(t.dailyDate)
      .where(sql`${t.cancelled} = 0`),
    index("due_rounds").on(t.ends).where(sql`${t.finalized} IS NULL AND ${t.cancelled}=0`),
  ],
);
export const gameSessions = sqliteTable("game_sessions", {
  id: text().primaryKey(), name: text().notNull(), status: text().notNull().default("live"),
  created: integer().notNull(), ended: integer(), lobbyEnabled: integer("lobby_enabled").notNull().default(0),
}, (t) => [uniqueIndex("one_live_game").on(t.status).where(sql`${t.status}='live'`),
  check("game_status", sql`${t.status} IN ('live','ended')`)]);
export const gameLobbyMembers = sqliteTable("game_lobby_members", {
  sessionId: text("session_id").notNull().references(() => gameSessions.id),
  userId: text("user_id").notNull().references(() => profiles.id),
  joined: integer().notNull(), ready: integer().notNull().default(0),
}, (t) => [uniqueIndex("one_lobby_membership").on(t.sessionId,t.userId), check("lobby_ready", sql`${t.ready} IN (0,1)`)]);
export const gameQueue = sqliteTable("game_queue", {
  id: text().primaryKey(), sessionId: text("session_id").notNull().references(() => gameSessions.id),
  promptId: text("prompt_id").references(() => prompts.id), prompt: text().notNull(),
  position: integer().notNull(), roundId: text("round_id").unique().references(() => rounds.id),
  removed: integer().notNull().default(0),
}, (t) => [index("game_queue_order").on(t.sessionId,t.position,t.id), check("queue_removed", sql`${t.removed} IN (0,1)`)]);
export const gameSessionSettings = sqliteTable("game_session_settings", {
  id: integer().primaryKey(), submissionSeconds: integer("submission_seconds").notNull(),
  votingSeconds: integer("voting_seconds").notNull(),
}, (t) => [check("single_game_settings", sql`${t.id}=1`),
  check("submission_duration", sql`${t.submissionSeconds} BETWEEN 10 AND 1800`),
  check("voting_duration", sql`${t.votingSeconds} BETWEEN 10 AND 1800`)]);
export const gameRewardSettings = sqliteTable("game_reward_settings", {
  id: integer().primaryKey(), data: text().notNull(), revision: integer().notNull().default(1),
});
export const powerupDrops = sqliteTable("powerup_drops", {
  id: text().primaryKey(), userId: text("user_id").notNull().references(() => profiles.id),
  roundId: text("round_id").notNull().references(() => rounds.id), sourceRoundId: text("source_round_id").notNull().references(() => rounds.id),
  itemId: text("item_id").notNull().references(() => catalog.id), quantity: integer().notNull(), name: text().notNull(),
  catalogRevision: integer("catalog_revision").notNull(), place: integer().notNull(), score: integer().notNull(), rules: text().notNull(),
  created: integer().notNull(), dismissed: integer().notNull().default(0),
}, (t) => [uniqueIndex("one_catchup_drop").on(t.roundId,t.userId),
  check("drop_quantity",sql`${t.quantity} BETWEEN 1 AND 5`),check("drop_dismissed",sql`${t.dismissed} IN (0,1)`)]);
export const submissions = sqliteTable(
  "submissions",
  {
    id: text().primaryKey(),
    roundId: text("round_id")
      .notNull()
      .references(() => rounds.id),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    content: text().notNull(),
    updated: integer().notNull(),
  },
  (t) => [uniqueIndex("one_entry").on(t.roundId, t.userId)],
);
export const submissionPresentation = sqliteTable("submission_presentation", {
  submissionId: text("submission_id").primaryKey().references(() => submissions.id),
  border: text().notNull(),
}, (t) => [check("valid_border_json", sql`json_valid(${t.border})`)]);
export const submissionMedia = sqliteTable(
  "submission_media",
  {
    submissionId: text("submission_id")
      .primaryKey()
      .references(() => submissions.id),
    mime: text().notNull(),
    image: blob({ mode: "buffer" }).notNull(),
  },
  (t) => [
    check("submission_media_mime", sql`${t.mime} IN ('image/gif','image/webp')`),
    check("submission_media_size", sql`length(${t.image}) BETWEEN 1 AND 2097152`),
  ],
);
export const responseComments = sqliteTable(
  "response_comments",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    content: text().notNull(),
    mime: text(),
    image: blob({ mode: "buffer" }),
  },
  (t) => [
    index("response_comment_page").on(t.submissionId, t.id),
    check("response_comment_length", sql`length(${t.content}) <= 1000 AND (length(${t.content}) > 0 OR ${t.image} IS NOT NULL)`),
    check("response_comment_image", sql`(${t.mime} IS NULL AND ${t.image} IS NULL) OR (${t.mime} IS NOT NULL AND ${t.mime} IN ('image/gif','image/webp') AND ${t.image} IS NOT NULL AND length(${t.image}) BETWEEN 1 AND 2097152)`),
  ],
);
export const responseAwards = sqliteTable(
  "response_awards",
  {
    submissionId: text("submission_id").notNull().references(() => submissions.id),
    award: text().notNull(),
    grantedBy: text("granted_by").notNull().references(() => profiles.id),
    created: integer().notNull(),
  },
  (t) => [
    uniqueIndex("one_response_award").on(t.submissionId, t.award),
    check("valid_response_award", sql`${t.award} IN ('reddit_gold','top_tier','skull')`),
  ],
);
export const achievementNotifications = sqliteTable(
  "achievement_notifications",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    userId: text("user_id").notNull().references(() => profiles.id),
    kind: text().notNull(),
    sourceId: text("source_id").notNull(),
    label: text().notNull(),
  },
  (t) => [
    index("achievement_notifications_by_player").on(t.userId, t.id),
    check("achievement_notification_kind", sql`${t.kind} IN ('award','badge')`),
  ],
);
export const responseReactions = sqliteTable(
  "response_reactions",
  {
    submissionId: text("submission_id").notNull().references(() => submissions.id),
    userId: text("user_id").notNull().references(() => profiles.id),
    reaction: text().notNull(),
  },
  (t) => [
    uniqueIndex("one_response_reaction").on(t.submissionId, t.userId, t.reaction),
    check("valid_response_reaction", sql`${t.reaction} IN ('heart','thumbs_up','skull','crying','talking')`),
  ],
);
export const ballots = sqliteTable(
  "ballots",
  {
    id: text().primaryKey(),
    roundId: text("round_id")
      .notNull()
      .references(() => rounds.id),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    choices: text().notNull(),
    updated: integer().notNull(),
  },
  (t) => [uniqueIndex("one_ballot").on(t.roundId, t.userId)],
);
export const catalog = sqliteTable(
  "catalog",
  {
    id: text().primaryKey(),
    revision: integer().notNull().default(1),
    name: text().notNull(),
    description: text().notNull(),
    icon: text().notNull(),
    image: text(),
    cost: integer().notNull(),
    effect: text().notNull(),
    parameter: integer().notNull(),
    enabled: integer().notNull().default(1),
    availableFrom: integer("available_from"),
    availableUntil: integer("available_until"),
    placeholder: integer().notNull().default(1),
  },
  (t) => [check("positive_cost", sql`${t.cost} >= 0`)],
);
export const wallets = sqliteTable(
  "wallets",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => profiles.id),
    balance: integer().notNull().default(0),
  },
  (t) => [check("no_overdraft", sql`${t.balance} >= 0`)],
);
export const ledger = sqliteTable(
  "ledger",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    roundId: text("round_id").references(() => rounds.id),
    kind: text().notNull(),
    amount: integer().notNull(),
    note: text().notNull(),
    created: integer().notNull(),
  },
  (t) => [
    uniqueIndex("one_starting_grant")
      .on(t.userId)
      .where(sql`${t.kind} = 'starting'`),
  ],
);
export const economyUpdates = sqliteTable("economy_updates", {
  id: text().primaryKey(),
  created: integer().notNull(),
});
export const purchases = sqliteTable("purchases", {
  id: text().primaryKey(),
  catalogRevision: integer("catalog_revision").notNull().default(1),
  userId: text("user_id")
    .notNull()
    .references(() => profiles.id),
  itemId: text("item_id")
    .notNull()
    .references(() => catalog.id),
  created: integer().notNull(),
});
export const inventory = sqliteTable(
  "inventory",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    itemId: text("item_id")
      .notNull()
      .references(() => catalog.id),
    quantity: integer().notNull().default(0),
  },
  (t) => [
    uniqueIndex("one_stock").on(t.userId, t.itemId),
    check("no_negative_stock", sql`${t.quantity} >= 0`),
  ],
);
export const powerupReservations = sqliteTable(
  "powerup_reservations",
  {
    id: text().primaryKey(),
    userId: text("user_id").notNull().references(() => profiles.id),
    roundId: text("round_id").notNull().references(() => rounds.id),
    itemId: text("item_id").notNull().references(() => catalog.id),
    catalogRevision: integer("catalog_revision").notNull(),
    name: text().notNull(),
    parameter: integer().notNull(),
    type: text().notNull().default("word_limit"),
    created: integer().notNull(),
  },
  (t) => [uniqueIndex("one_powerup_reservation").on(t.userId, t.roundId)],
);
export const roundClosures = sqliteTable("round_closures", {
  roundId: text("round_id").primaryKey().references(() => rounds.id),
  ownerId: text("owner_id").notNull().references(() => profiles.id),
  originalEnds: integer("original_ends").notNull(),
  closed: integer().notNull(),
});
export const activations = sqliteTable(
  "activations",
  {
    id: text().primaryKey(),
    catalogRevision: integer("catalog_revision").notNull().default(1),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    roundId: text("round_id")
      .notNull()
      .references(() => rounds.id),
    submissionId: text("submission_id")
      .notNull()
      .references(() => submissions.id),
    itemId: text("item_id")
      .notNull()
      .references(() => catalog.id),
    created: integer().notNull(),
  },
  (t) => [uniqueIndex("one_activation").on(t.userId, t.roundId)],
);
export const effects = sqliteTable("effects", {
  activationId: text("activation_id")
    .primaryKey()
    .references(() => activations.id),
  roundId: text("round_id")
    .notNull()
    .references(() => rounds.id),
  submissionId: text("submission_id")
    .notNull()
    .references(() => submissions.id),
  name: text().notNull(),
  type: text().notNull(),
  parameter: integer().notNull(),
});
export const receipts = sqliteTable(
  "receipts",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    roundId: text("round_id")
      .notNull()
      .references(() => rounds.id),
    kind: text().notNull(),
  },
  (t) => [uniqueIndex("one_receipt").on(t.userId, t.roundId, t.kind)],
);
export const results = sqliteTable("results", {
  submissionId: text("submission_id")
    .primaryKey()
    .references(() => submissions.id),
  roundId: text("round_id")
    .notNull()
    .references(() => rounds.id),
  userId: text("user_id")
    .notNull()
    .references(() => profiles.id),
  rank: integer().notNull(),
  raw: integer().notNull(),
  bonus: integer().notNull(),
  score: integer().notNull(),
  followers: integer().notNull(),
  breakdown: text().notNull(),
});
export const followerAwards = sqliteTable(
  "follower_awards",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    roundId: text("round_id")
      .notNull()
      .references(() => rounds.id),
    amount: integer().notNull(),
  },
  (t) => [uniqueIndex("one_followers").on(t.userId, t.roundId)],
);
export const audit = sqliteTable("audit", {
  id: text().primaryKey(),
  actor: text().notNull(),
  action: text().notNull(),
  payload: text().notNull(),
  created: integer().notNull(),
});

export const rateLimits = sqliteTable(
  "rate_limits",
  {
    id: text().primaryKey(),
    bucket: integer().notNull(),
    count: integer().notNull(),
  },
  (t) => [check("request_limit", sql`${t.count} <= 60`)],
);

export const socialSettings = sqliteTable("social_settings", {
  id: integer().primaryKey(),
  data: text().notNull(),
  revision: integer().notNull().default(1),
});
export const socialSettingsVersions = sqliteTable("social_settings_versions", {
  revision: integer().primaryKey(),
  effectiveDay: text("effective_day").notNull(),
  data: text().notNull(),
  created: integer().notNull(),
});
export const tiers = sqliteTable(
  "tiers",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    description: text().notNull(),
    icon: text().notNull(),
    image: text().notNull().default(""),
    color: text().notNull(),
    colorEnd: text("color_end").notNull(),
    threshold: integer().notNull(),
    sortOrder: integer("sort_order").notNull(),
    enabled: integer().notNull().default(1),
    celebration: integer().notNull().default(1),
    placeholder: integer().notNull().default(1),
  },
  (t) => [check("tier_threshold", sql`${t.threshold} >= 0`)],
);
export const cosmetics = sqliteTable("cosmetics", {
  id: text().primaryKey(),
  name: text().notNull(),
  description: text().notNull(),
  kind: text().notNull(),
  effect: text().notNull(),
  params: text().notNull(),
  icon: text().notNull(),
  image: text().notNull().default(""),
  enabled: integer().notNull().default(1),
  unlockType: text("unlock_type").notNull(),
  unlockValue: integer("unlock_value").notNull().default(0),
  unlockTarget: text("unlock_target").notNull().default(""),
  placeholder: integer().notNull().default(1),
  revision: integer().notNull().default(1),
});
export const cosmeticOwnership = sqliteTable(
  "cosmetic_ownership",
  {
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    itemId: text("item_id")
      .notNull()
      .references(() => cosmetics.id),
    source: text().notNull(),
    earned: integer().notNull(),
  },
  (t) => [uniqueIndex("one_cosmetic_owner").on(t.userId, t.itemId)],
);
export const profileStyles = sqliteTable("profile_styles", {
  userId: text("user_id")
    .primaryKey()
    .references(() => profiles.id),
  data: text().notNull(),
  revision: integer().notNull().default(1),
});
export const equippedCosmetics = sqliteTable(
  "equipped_cosmetics",
  {
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    slot: text().notNull(),
    itemId: text("item_id")
      .notNull()
      .references(() => cosmetics.id),
  },
  (t) => [
    uniqueIndex("one_equipped_slot").on(t.userId, t.slot),
    uniqueIndex("one_equipped_item").on(t.userId, t.itemId),
  ],
);
export const tierAwards = sqliteTable(
  "tier_awards",
  {
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    tierId: text("tier_id")
      .notNull()
      .references(() => tiers.id),
    earned: integer().notNull(),
    acknowledged: integer().notNull().default(0),
  },
  (t) => [uniqueIndex("one_tier_award").on(t.userId, t.tierId)],
);
export const dailyActivity = sqliteTable(
  "daily_activity",
  {
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    day: text().notNull(),
    source: text().notNull(),
    roundId: text("round_id")
      .notNull()
      .references(() => rounds.id),
    created: integer().notNull(),
  },
  (t) => [uniqueIndex("one_activity_day").on(t.userId, t.day)],
);
export const streakState = sqliteTable(
  "streak_state",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => profiles.id),
    createdDay: text("created_day").notNull(),
    lastDay: text("last_day").notNull(),
    current: integer().notNull().default(0),
    longest: integer().notNull().default(0),
    freezeBalance: integer("freeze_balance").notNull().default(0),
    lastPeriod: text("last_period").notNull().default(""),
    activeDays: integer("active_days").notNull().default(0),
    revision: integer().notNull().default(0),
    token: text().notNull().default(""),
  },
  (t) => [
    check(
      "streak_nonnegative",
      sql`${t.current} >= 0 AND ${t.longest} >= ${t.current} AND ${t.freezeBalance} >= 0`,
    ),
  ],
);
export const streakDays = sqliteTable(
  "streak_days",
  {
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    day: text().notNull(),
    status: text().notNull(),
    streak: integer().notNull(),
    rules: text().notNull(),
  },
  (t) => [uniqueIndex("one_streak_day").on(t.userId, t.day)],
);
export const freezeGrants = sqliteTable(
  "freeze_grants",
  {
    userId: text("user_id")
      .notNull()
      .references(() => profiles.id),
    period: text().notNull(),
    day: text().notNull(),
    amount: integer().notNull(),
    balance: integer().notNull(),
    rules: text().notNull(),
  },
  (t) => [uniqueIndex("one_freeze_refill").on(t.userId, t.period)],
);
export const streakMilestones = sqliteTable("streak_milestones", {
  id: text().primaryKey(),
  name: text().notNull(),
  description: text().notNull(),
  days: integer().notNull(),
  cosmeticId: text("cosmetic_id")
    .notNull()
    .references(() => cosmetics.id),
  enabled: integer().notNull().default(1),
  placeholder: integer().notNull().default(1),
});
