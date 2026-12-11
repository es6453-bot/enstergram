import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createClient } from "@libsql/client";
import ts from "typescript";
import sharp from "sharp";
import { adaptClient } from "../lib/database.ts";
import {
  githubSubject,
  isOwner,
  isAllowedPlayer,
} from "../lib/identity-policy.ts";
import { migrate } from "../scripts/migrations.mjs";
import { restoreSnapshot } from "../scripts/restore-core.mjs";
import { resetProgress, PROGRESS_TABLES } from "../scripts/reset-progress-core.mjs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
let server;
before(async () => {
  mkdirSync(".test-runtime/platform", { recursive: true });
  for (const name of [
    "rules",
    "time",
    "progression",
    "social-seed",
    "social",
    "identity-policy",
    "access",
    "media-limits",
    "response-media",
    "comments",
    "response-engagement",
    "response-style",
    "live-game",
    "game-rewards",
    "server",
  ]) {
    let code = readFileSync(`lib/${name}.ts`, "utf8")
      .replace(
        /import\s*\{\s*database\s*\}\s*from\s*["']\.\/database["'];?/,
        "const database=()=>globalThis.__platformDb;",
      )
      .replace(
        /from\s*["']\.\/(rules|time|progression|social-seed|social|identity-policy|access|response-media|media-limits|comments|response-engagement|response-style|live-game|game-rewards)["']/g,
        (_, moduleName) => `from './${moduleName}.mjs'`,
      );
    writeFileSync(
      `.test-runtime/platform/${name}.mjs`,
      ts.transpileModule(code, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText,
    );
  }
  server = await import("../.test-runtime/platform/server.mjs");
});
async function fresh() {
  const client = createClient({ url: "file::memory:" });
  await migrate(client);
  // Historical regression fixtures explicitly retain their original 3/2/1 rules.
  const { DEFAULTS } = await import("../lib/rules.ts");
  await client.execute({sql:"INSERT INTO settings VALUES(1,?,1)",args:[JSON.stringify(DEFAULTS)]});
  globalThis.__platformDb = adaptClient(client);
  return client;
}
test("libSQL applies all migrations once and exposes fractional server timestamps", async () => {
  const client = await fresh();
  try {
    assert.equal(
      (await client.execute("SELECT COUNT(*) AS n FROM _app_migrations"))
        .rows[0].n,
      22,
    );
    assert.equal((await migrate(client)).applied, 0);
    const r = await client.execute("SELECT unixepoch('subsec') AS now");
    assert.ok(r.rows[0].now > 0);
    await assert.rejects(
      client.execute("INSERT INTO wallets VALUES('missing-user',1)"),
      /FOREIGN KEY/,
    );
  } finally {
    client.close();
  }
});
test("failed schema migration rolls back DDL and never records success", async () => {
  const directory = resolve(".test-runtime/platform/failing-migration");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    resolve(directory, "0000_fail.sql"),
    "CREATE TABLE should_rollback(id INTEGER);\n--> statement-breakpoint\nTHIS IS INVALID SQL;",
  );
  const client = createClient({ url: "file::memory:" });
  try {
    await assert.rejects(migrate(client, pathToFileURL(directory + "/")));
    assert.equal(
      (
        await client.execute(
          "SELECT name FROM sqlite_master WHERE name='should_rollback'",
        )
      ).rows.length,
      0,
    );
    assert.equal(
      (await client.execute("SELECT COUNT(*) AS n FROM _app_migrations"))
        .rows[0].n,
      0,
    );
  } finally {
    client.close();
  }
});
test("response API rejects long dashed and underscored tokens, including with Word Expansion", async () => {
  const client = await fresh();
  try {
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','alice','player',0)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('round',1,'Prompt',?,?,?,'{\"wordLimit\":10}')", args: [now - 1000, now + 60_000, now + 120_000] },
      "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('expand','Expand','Expand','Type',0,'word_limit',15)",
      "INSERT INTO inventory VALUES('expand-stock','alice','expand',1)",
    ], "write");
    const submit = (content) => server.mutate("submit", { roundId: "round", content }, { id: "alice" });
    await assert.rejects(submit("alpha_bravo_charlie_delta"), /20 characters/);
    await assert.rejects(submit("alpha-bravo-charlie-delta"), /20 characters/);
    await assert.rejects(submit("hello " + "-".repeat(21)), /20 characters/);
    await submit("abcdefghijklmnopqrst");
    const entry = await server.one("SELECT id FROM submissions");
    await server.mutate("activate", {
      roundId: "round", itemId: "expand", revision: 1, submissionId: entry.id,
    }, { id: "alice" });
    await assert.rejects(submit("é".repeat(21)), /20 characters/);
    await submit(`one two three four five six seven eight nine ten ${"e\u0301".repeat(20)}`);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM receipts")).n, 1);
  } finally {
    client.close();
  }
});
test("GIF power-up spends inventory once and exposes media only in the appropriate round phase", async () => {
  const client = await fresh();
  try {
    const { processResponseImage, readResponseImage } = await import("../.test-runtime/platform/response-media.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','alice','player',0),('bob','bob','player',0),('eve','eve','player',0)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0),('eve',0)",
      "INSERT INTO ledger VALUES('grant','alice',NULL,'admin',100,'test',0)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('round',1,'Prompt',?,?,?,?)", args: [now - 1000, now + 60_000, now + 120_000, JSON.stringify({ wordLimit: 10, votePoints: [3, 2, 1, -1], minEntries: 5, submissionClout: 10, votingClout: 5, podiumClout: [30, 20, 10] })] },
      "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('gif','GIF','GIF','Image',50,'media_response',1)",
    ], "write");
    const gif = await sharp(Buffer.concat([Buffer.alloc(12), Buffer.alloc(12, 255)]), {
      raw: { width: 2, height: 4, pageHeight: 2, channels: 3 },
    }).gif({ delay: [100, 100] }).toBuffer();
    const upload = (bytes = gif, itemId = "gif") => {
      const form = new FormData();
      form.set("roundId", "round");
      if (itemId) form.set("itemId", itemId);
      form.set("revision", "1");
      form.set("image", new File([bytes], "image.gif", { type: "image/gif" }));
      return form;
    };
    await assert.rejects(server.submitMedia(upload(), "bob"), /inventory/);
    await server.mutate("purchase", { itemId: "gif", revision: 1, key: "test" }, { id: "alice" });
    await server.mutate("submit", { roundId: "round", content: "Text draft" }, { id: "alice" });
    const entry = await server.one("SELECT id FROM submissions");
    await server.mutate("activate", {
      roundId: "round", itemId: "gif", revision: 1, submissionId: entry.id,
    }, { id: "alice" });
    await assert.rejects(server.submitMedia(upload(Buffer.from("<svg/>")), "alice"), /Choose a GIF/);
    assert.equal((await server.one("SELECT content FROM submissions")).content, "Text draft");
    assert.equal((await server.one("SELECT quantity FROM inventory")).quantity, 0);
    await Promise.all([server.submitMedia(upload(), "alice"), server.submitMedia(upload(), "alice")]);
    assert.equal((await server.one("SELECT quantity FROM inventory")).quantity, 0);
    assert.equal((await server.one("SELECT balance FROM wallets WHERE user_id='alice'")).balance, 50);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM activations")).n, 1);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM receipts")).n, 1);
    const db = globalThis.__platformDb;
    const saved = await readResponseImage(db, entry.id, "alice");
    assert.equal(saved.mime, "image/gif");
    assert.equal((await sharp(Buffer.from(saved.image), { animated: true }).metadata()).pages, 2);
    assert.equal(await readResponseImage(db, entry.id), null);
    assert.equal(await readResponseImage(db, entry.id, "bob"), null);
    await client.batch([
      "INSERT INTO auth_identities VALUES('google','alice-subject','alice',1)",
      "INSERT INTO google_accounts VALUES('alice-subject','alice','alice@example.com',1)",
      "INSERT INTO staff_roles VALUES('alice','owner','alice-subject','alice',1)",
      "INSERT INTO auth_identities VALUES('google','eve-subject','eve',1)",
      "INSERT INTO google_accounts VALUES('eve-subject','eve','eve@example.com',1)",
      "INSERT INTO staff_roles VALUES('eve','admin','eve-subject','alice',1)",
    ], "write");
    assert.equal((await readResponseImage(db, entry.id, "eve")).mime, "image/gif");
    assert.equal((await server.awardFeed("round", "eve")).entries[0].has_media, 1);
    await server.mutate("responseAward", { submissionId: entry.id, award: "skull", enabled: true }, { id: "eve" });
    await server.mutate("responseAward", { submissionId: entry.id, award: "skull", enabled: false }, { id: "eve" });
    await client.execute("DELETE FROM staff_roles WHERE user_id='eve'");
    assert.equal(await readResponseImage(db, entry.id, "eve"), null);
    await assert.rejects(server.awardFeed("round", "eve"), /Administrator/);
    await assert.rejects(server.mutate("responseAward", { submissionId: entry.id, award: "skull", enabled: true }, { id: "eve" }), /Administrator/);
    await assert.rejects(server.mutate("submit", { roundId: "round", content: "Back to text" }, { id: "alice" }), /another GIF or image/);
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "orange" } }).png().toBuffer();
    assert.equal((await processResponseImage(png)).mime, "image/webp");
    await server.submitMedia(upload(png, null), "alice");
    await client.execute("DROP TRIGGER round_snapshot"); // Advance fixture through the round phases.
    await client.execute({ sql: "UPDATE rounds SET closes=? WHERE id='round'", args: [Date.now() - 100] });
    const voting = await server.feed("round", "bob");
    assert.deepEqual(voting.entries, [{
      id: entry.id, content: "", has_media: 1, responseBorder: { color: "#655675", style: "solid", width: 2, radius: 16, glow: false },
    }]);
    assert.equal((await readResponseImage(db, entry.id, "bob")).mime, "image/webp");
    assert.equal(await readResponseImage(db, entry.id), null);
    await assert.rejects(server.submitMedia(upload(), "alice"), /closed/);
    await server.mutate("vote", { roundId: "round", choices: [entry.id, null, null, null] }, { id: "bob" });
    await client.execute({ sql: "UPDATE rounds SET ends=? WHERE id='round'", args: [Date.now() - 10] });
    const results = await server.feed("round", "bob");
    assert.equal(results.entries[0].score, 3);
    assert.equal(results.entries[0].bonus, 0);
    assert.equal(results.entries[0].has_media, 1);
    assert.equal((await readResponseImage(db, entry.id)).mime, "image/webp");
  } finally {
    client.close();
  }
});
test("anonymous comments support multiple pages, enforce round visibility, and allow owners and staff to remove them", async () => {
  const client = await fresh();
  try {
    const { commentPage } = await import("../.test-runtime/platform/comments.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','alice','player',0),('bob','bob','player',0),('staff','staff','player',0)",
      "INSERT INTO auth_identities VALUES('google','staff-subject','staff',1)",
      "INSERT INTO google_accounts VALUES('staff-subject','staff','staff@example.com',1)",
      "INSERT INTO staff_roles VALUES('staff','owner','staff-subject','staff',1)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('round',1,'Prompt',?,?,?,'{}')", args: [now - 1000, now + 60_000, now + 120_000] },
      "INSERT INTO submissions VALUES('entry','round','alice','My response',0)",
    ], "write");
    const db = globalThis.__platformDb;
    const add = (content) => server.mutate("addComment", { submissionId: "entry", content }, { id: "bob" });
    const remove = (commentId, id) => server.mutate("removeComment", { commentId }, { id });
    assert.equal(await commentPage(db, "bob", "entry"), null);
    await assert.rejects(add("Private"), /unavailable/);
    await client.execute("DROP TRIGGER round_snapshot");
    await client.execute({ sql: "UPDATE rounds SET closes=? WHERE id='round'", args: [Date.now() - 50] });
    await assert.rejects(add(" "), /up to 1000/);
    for (let i = 1; i <= 25; i++) await add(`Comment ${i}`);
    const first = await commentPage(db, "alice", "entry");
    assert.equal(first.comments.length, 20);
    assert.deepEqual(first.comments[0], { id: 25, content: "Comment 25", own: false, canRemove: false });
    const older = await commentPage(db, "bob", "entry", first.next);
    const votingComments = (await server.feed("round", "bob")).entries[0].commentPage;
    assert.deepEqual(votingComments, await commentPage(db, "bob", "entry"));
    assert.equal(older.comments.length, 5);
    assert.equal(older.comments[0].own, true);
    assert.equal(older.next, null);
    await assert.rejects(remove(25, "alice"), /could not be removed/);
    await remove(25, "bob");
    assert.equal((await commentPage(db, "staff", "entry")).comments[0].canRemove, true);
    await remove(24, "staff");
    assert.equal((await commentPage(db, "alice", "entry")).comments[0].id, 23);
    await client.execute("UPDATE rounds SET cancelled=1");
    assert.equal(await commentPage(db, "bob", "entry"), null);
    await assert.rejects(add("Cancelled"), /unavailable/);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM receipts")).n, 0);
  } finally {
    client.close();
  }
});
test("open ballots ignore former downvotes and reject new ones while past rounds retain their scores", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const now = Date.now();
    const rules = JSON.stringify({ ...DEFAULTS, votePoints: [3, 2, 1, -1] });
    await client.batch([
      "INSERT INTO profiles VALUES('alice','alice','player',0),('bob','bob','player',0)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0)",
      "DROP TRIGGER ballot_positive_insert",
      "DROP TRIGGER round_snapshot",
      ...["open", "past"].flatMap((round) => [
        { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES(?,1,'Prompt',?,?,?,?)", args: [round, now - 200_000, now + 60_000, now + 120_000, rules] },
        { sql: "INSERT INTO submissions VALUES(?,?, 'alice','Response',0)", args: [`${round}-entry`, round] },
        { sql: "UPDATE rounds SET closes=? WHERE id=?", args: [now - 100_000, round] },
        { sql: "INSERT INTO ballots VALUES(?,?,'bob',?,0)", args: [round, round, JSON.stringify([null, null, null, `${round}-entry`])] },
      ]),
      { sql: "UPDATE rounds SET ends=? WHERE id='past'", args: [now - 60_000] },
    ], "write");
    await assert.rejects(server.mutate("vote", {
      roundId: "open", choices: [null, null, null, "open-entry"],
    }, { id: "bob" }), /three favorites/);
    assert.deepEqual(JSON.parse((await server.feed("open", "bob")).ballot.choices), [null, null, null]);
    await client.execute({ sql: "UPDATE economy_updates SET created=? WHERE id='positive-ballots-v1'", args: [now - 30_000] });
    await client.execute({ sql: "UPDATE rounds SET ends=? WHERE id='open'", args: [now - 1] });
    const open = (await server.feed("open", "bob")).entries[0];
    const past = (await server.feed("past", "bob")).entries[0];
    assert.equal(open.score, 0);
    assert.deepEqual(JSON.parse(open.breakdown).counts, [0, 0, 0]);
    assert.equal(past.score, -1);
    const { commentPage } = await import("../.test-runtime/platform/comments.mjs");
    await server.mutate("addComment", { submissionId: "open-entry", content: "After results" }, { id: "bob" });
    const resultComments = (await server.feed("open", "alice")).entries[0].commentPage;
    assert.deepEqual(resultComments, await commentPage(globalThis.__platformDb, "alice", "open-entry"));
  } finally {
    client.close();
  }
});
test("a delayed scheduler settles due rounds once after ballots become immutable", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','alice','player',0),('bob','bob','player',0)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('previous',1,'Prompt',?,?,?,?)",
        args: [now - 60000, now + 60000, now + 120000, JSON.stringify(DEFAULTS)] },
      "INSERT INTO submissions VALUES('entry','previous','alice','Anonymous until results',0)",
      "DROP TRIGGER round_snapshot",
      { sql: "UPDATE rounds SET closes=? WHERE id='previous'", args: [now - 1000] },
    ], "write");
    await server.mutate("vote", { roundId: "previous", choices: ["entry", null, null] }, { id: "bob" });
    const prior = await server.feed("previous", "bob");
    assert.equal(prior.entries[0].user_id, undefined);
    assert.equal(prior.entries[0].score, undefined);
    await server.finalizeDueRounds();
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM results")).n, 0);
    await client.execute({ sql: "UPDATE rounds SET ends=? WHERE id='previous'", args: [now - 10] });
    await assert.rejects(server.mutate("vote", { roundId: "previous", choices: ["entry", null, null] }, { id: "bob" }), /Voting is closed/);
    await assert.rejects(client.execute("UPDATE ballots SET choices='[null,null,null]'"), /Voting window closed/);
    await Promise.all([server.finalizeDueRounds(), server.finalizeDueRounds()]);
    assert.deepEqual((await server.feed("previous", "bob", true)).entries, []);
    assert.equal((await server.feed("previous", "bob")).entries[0].score, 3);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM results")).n, 1);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM ledger WHERE kind='voting'")).n, 1);
  } finally {
    client.close();
  }
});
test("response awards, voting reactions, the winner badge and comment images respect their access and scoring rules", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const { commentPage, readCommentImage } = await import("../.test-runtime/platform/comments.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','Alice','player',0),('bob','Bob','player',0),('staff','Staff','player',0)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0)",
      "INSERT INTO auth_identities VALUES('google','staff-subject','staff',1)",
      "INSERT INTO google_accounts VALUES('staff-subject','staff','staff@example.com',1)",
      "INSERT INTO staff_roles VALUES('staff','owner','staff-subject','staff',1)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('round',1,'Prompt',?,?,?,?)",
        args: [now - 60000, now + 60000, now + 120000, JSON.stringify(DEFAULTS)] },
      "INSERT INTO submissions VALUES('entry','round','alice','Anonymous until results',0),('other','round','bob','Second response',0)",
      "DROP TRIGGER round_snapshot",
    ], "write");
    const db = globalThis.__platformDb;
    const react = (id, enabled = true) => server.mutate("responseReaction", {
      submissionId: "entry", reaction: "heart", enabled,
    }, { id });
    const award = (id, enabled = true) => server.mutate("responseAward", {
      submissionId: "entry", award: "reddit_gold", enabled,
    }, { id });
    await assert.rejects(react("bob"), /during voting/);
    await assert.rejects(award("bob"), /Administrator/);
    await assert.rejects(server.awardFeed("round", "bob"), /Administrator/);
    await Promise.all([award("staff"), award("staff")]);
    const staffEntries = (await server.awardFeed("round", "staff")).entries;
    assert.equal(staffEntries.length, 2);
    assert.deepEqual(staffEntries.find((s) => s.id === "entry").awards, ["reddit_gold"]);
    for (const entry of staffEntries) {
      assert.deepEqual(Object.keys(entry).sort(), ["awards", "content", "has_media", "id"]);
    }
    assert.deepEqual((await server.feed("round", "bob")).entries, []);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM achievement_notifications WHERE kind='award'")).n, 1);
    await award("staff", false);
    await client.execute({ sql: "UPDATE rounds SET closes=? WHERE id='round'", args: [now - 1000] });
    await assert.rejects(react("alice"), /other players/);
    await Promise.all([react("bob"), react("bob"), react("staff")]);
    await Promise.all([award("staff"), award("staff")]);
    const votingEntry = (await server.feed("round", "bob")).entries[0];
    assert.deepEqual(votingEntry.awards, ["reddit_gold"]);
    assert.deepEqual(votingEntry.reactions, [{ reaction: "heart", total: 2, own: true }]);
    assert.equal(votingEntry.user_id, undefined);
    assert.equal(votingEntry.name, undefined);
    assert.equal(votingEntry.score, undefined);
    assert.equal(votingEntry.rank, undefined);
    await award("staff", false);
    assert.deepEqual((await server.feed("round", "bob")).entries[0].awards ?? [], []);
    await award("staff");
    await assert.rejects(server.mutate("responseAward", { submissionId: "missing", award: "skull", enabled: true }, { id: "staff" }), /available round/);
    await react("staff", false);
    await assert.rejects(award("bob"), /Administrator/);
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "orange" } }).gif().toBuffer();
    const form = new FormData();
    form.set("submissionId", "entry");
    form.set("image", new File([gif], "animation.gif", { type: "image/gif" }));
    await server.submitCommentMedia(form, "bob");
    const { comments: [comment] } = await commentPage(db, "alice", "entry");
    assert.deepEqual(comment, { id: comment.id, content: "", own: false, canRemove: false, hasImage: true });
    assert.equal((await readCommentImage(db, "alice", comment.id)).mime, "image/gif");
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM ledger")).n, 0);
    await server.mutate("removeComment", { commentId: comment.id }, { id: "staff" });
    assert.equal(await readCommentImage(db, "alice", comment.id), null);
    await server.mutate("vote", { roundId: "round", choices: ["entry", null, null] }, { id: "bob" });
    await client.execute({ sql: "UPDATE rounds SET ends=? WHERE id='round'", args: [now - 10] });
    await server.finalizeDueRounds();
    await assert.rejects(react("bob"), /during voting/);
    await Promise.all([award("staff"), award("staff")]);
    const result = (await server.feed("round", "bob")).entries[0];
    assert.deepEqual(result.awards, ["reddit_gold"]);
    assert.equal(result.score, 3);
    const relevantNotices = async (id) => (await server.state(id)).notifications
      .filter(({ kind, label }) => kind === "award" || label === "Top Response");
    const aliceNotices = await relevantNotices("alice");
    assert.deepEqual(aliceNotices.map(({ kind, label }) => [kind, label]), [
      ["award", "reddit_gold"], ["badge", "Top Response"],
    ]);
    const [awardNotice, badgeNotice] = aliceNotices;
    assert.deepEqual(await relevantNotices("bob"), []);
    const dismiss = (id, notificationId) => server.mutate("dismissAchievement", { notificationId }, { id });
    await dismiss("bob", badgeNotice.id);
    assert.deepEqual(await relevantNotices("alice"), [awardNotice, badgeNotice]);
    await dismiss("alice", badgeNotice.id);
    await dismiss("alice", badgeNotice.id);
    assert.deepEqual(await relevantNotices("alice"), [awardNotice]);
    await award("staff", false);
    assert.deepEqual((await server.feed("round", "bob")).entries[0].awards, []);
    assert.deepEqual(await relevantNotices("alice"), []);
    const { socialState } = await import("../.test-runtime/platform/social.mjs");
    assert.ok((await socialState(db, "alice", false)).ownership.some((item) => item.item_id === "top-response"));
    assert.ok(!(await socialState(db, "bob", false)).ownership.some((item) => item.item_id === "top-response"));
  } finally {
    client.close();
  }
});
test("instant word expansion purchases activate without submissions and preserve their snapshot through concurrent retries", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','Alice','player',0)",
      "INSERT INTO wallets VALUES('alice',0)",
      "INSERT INTO ledger VALUES('starting','alice',NULL,'starting',100,'test',0)",
      { sql: "UPDATE settings SET data=? WHERE id=1", args: [JSON.stringify(DEFAULTS)] },
      "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('speaker','Loudspeakers','15 words','Type',10,'word_limit',15)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('current',1,'Prompt',?,?,?,?)",
        args: [now - 1000, now + 60000, now + 120000, JSON.stringify(DEFAULTS)] },
    ], "write");
    const purchase = { action: "purchase", key: "instant", itemId: "speaker", revision: 1, activateRoundId: "current" };
    await Promise.all([server.mutate("purchase", purchase, { id: "alice" }), server.mutate("purchase", purchase, { id: "alice" })]);
    assert.equal((await server.one("SELECT balance FROM wallets")).balance, 90);
    assert.equal((await server.one("SELECT quantity FROM inventory")).quantity, 0);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM powerup_reservations")).n, 1);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM submissions")).n, 0);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM receipts")).n, 0);
    const state = await server.state("alice");
    assert.equal(state.active[0].type, "word_limit");
    assert.equal(state.active[0].parameter, 15);
    assert.equal(state.active[0].submission_id, null);
    await assert.rejects(server.mutate("purchase", { ...purchase, key: "conflict" }, { id: "alice" }));
    assert.equal((await server.one("SELECT balance FROM wallets")).balance, 90);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM purchases")).n, 1);
    await client.execute("UPDATE catalog SET parameter=20,revision=2,enabled=0 WHERE id='speaker'");
    const content = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen";
    await server.mutate("submit", { roundId: "current", content }, { id: "alice" });
    await server.mutate("submit", { roundId: "current", content }, { id: "alice" });
    const activation = await server.one("SELECT * FROM activations");
    const effect = await server.one("SELECT * FROM effects");
    assert.equal(effect.parameter, 15);
    assert.equal(effect.submission_id, activation.submission_id);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM receipts")).n, 1);
    assert.equal((await server.one("SELECT quantity FROM inventory")).quantity, 0);
    await server.mutate("purchase", purchase, { id: "alice" });
    await server.mutate("activate", { roundId: "current", itemId: "speaker", revision: 1 }, { id: "alice" });
    assert.equal((await server.one("SELECT balance FROM wallets")).balance, 90);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM activations")).n, 1);
    assert.equal((await server.state("alice")).active.length, 1);
  } finally {
    client.close();
  }
});

test("every supported power-up can activate before a response while the submission deadline stays enforced", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const now = Date.now();
    await client.execute({
      sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('current',1,'Prompt',?,?,?,?)",
      args: [now - 1000, now + 60000, now + 120000, JSON.stringify(DEFAULTS)],
    });
    const definitions = [
      ["word", "word_limit", 15], ["boost", "positive_multiplier", 2],
      ["likes", "clout_multiplier", 3], ["media", "media_response", 1],
    ];
    for (const [user, effect, parameter] of definitions) {
      await client.batch([
        { sql: "INSERT INTO profiles(id,name) VALUES(?,?)", args: [user, user] },
        { sql: "INSERT INTO wallets VALUES(?,0)", args: [user] },
        { sql: "INSERT INTO ledger VALUES(?,?,NULL,'starting',1000,'test',0)", args: [`grant-${user}`, user] },
        { sql: "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES(?,?,'Power-up','Zap',10,?,?)",
          args: [user, user, effect, parameter] },
      ], "write");
      const purchase = { key: `purchase-${user}`, itemId: user, revision: 1, activateRoundId: "current" };
      await Promise.all([
        server.mutate("purchase", purchase, { id: user }),
        server.mutate("purchase", purchase, { id: user }),
      ]);
      assert.equal((await server.one("SELECT balance FROM wallets WHERE user_id=?", user)).balance, 990);
      const state = await server.state(user);
      assert.equal(state.active[0].type, effect);
      assert.equal(state.active[0].parameter, parameter);
      assert.equal(state.active[0].submission_id, null);
      await client.execute({ sql: "UPDATE catalog SET effect='word_limit',parameter=20,revision=2,enabled=0 WHERE id=?", args: [user] });
    }
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM submissions")).n, 0);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM receipts")).n, 0);
    for (const [user] of definitions.slice(0, 3))
      await server.mutate("submit", { roundId: "current", content: "This response has five words" }, { id: user });
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "orange" } }).gif().toBuffer();
    const form = new FormData();
    form.set("roundId", "current");
    form.set("image", new File([gif], "animation.gif", { type: "image/gif" }));
    await server.submitMedia(form, "media");
    for (const [user, effect, parameter] of definitions) {
      const applied = await server.one(
        "SELECT e.type,e.parameter FROM effects e JOIN activations a ON a.id=e.activation_id WHERE a.user_id=?", user,
      );
      assert.equal(applied.type, effect);
      assert.equal(applied.parameter, parameter);
      assert.equal((await server.one("SELECT quantity FROM inventory WHERE user_id=?", user)).quantity, 0);
      assert.equal((await server.state(user)).active.length, 1);
    }
    await client.batch([
      "INSERT INTO profiles(id,name) VALUES('late','Late')",
      "INSERT INTO inventory VALUES('late-stock','late','word',1)",
      "UPDATE catalog SET enabled=1 WHERE id='word'",
      "DROP TRIGGER round_snapshot",
      { sql: "UPDATE rounds SET closes=? WHERE id='current'", args: [now - 100] },
    ], "write");
    await assert.rejects(server.mutate("activate", {
      itemId: "word", revision: 2, roundId: "current",
    }, { id: "late" }), /unavailable/);
    assert.equal((await server.one("SELECT quantity FROM inventory WHERE user_id='late'")).quantity, 1);
    const entries = await server.all("SELECT user_id,id FROM submissions");
    await server.mutate("vote", {
      roundId: "current",
      choices: ["boost", "likes", "media"].map((user) => entries.find((entry) => entry.user_id === user).id),
    }, { id: "word" });
    await client.execute({ sql: "UPDATE rounds SET ends=? WHERE id='current'", args: [Date.now() - 10] });
    await server.finalizeDueRounds();
    assert.equal((await server.one("SELECT score FROM results WHERE user_id='boost'")).score, 6);
    assert.equal((await server.one("SELECT amount FROM ledger WHERE user_id='likes' AND kind='brand'")).amount, 20);
  } finally {
    client.close();
  }
});

test("only the Owner can end voting early and immediate results and reward settlement remain idempotent", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('owner','Owner','player',0),('admin','Admin','player',0),('alice','Alice','player',0),('bob','Bob','player',0)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0)",
      "INSERT INTO auth_identities VALUES('google','owner-subject','owner',1),('google','admin-subject','admin',1)",
      "INSERT INTO google_accounts VALUES('owner-subject','owner','owner@example.com',1),('admin-subject','admin','admin@example.com',1)",
      "INSERT INTO staff_roles VALUES('owner','owner','owner-subject','owner',1),('admin','admin','admin-subject','owner',1)",
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('vote',1,'Voting prompt',?,?,?,?)",
        args: [now - 60000, now - 30000, now + 120000, JSON.stringify(DEFAULTS)] },
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('today',2,'Today prompt',?,?,?,?)",
        args: [now - 1000, now + 60000, now + 120000, JSON.stringify(DEFAULTS)] },
      "DROP TRIGGER submission_insert_window",
      "INSERT INTO submissions VALUES('entry','vote','alice','Response',0)",
    ], "write");
    await server.mutate("vote", { roundId: "vote", choices: ["entry", null, null] }, { id: "bob" });
    const close = (id, roundId = "vote") => server.mutate("closeVotingEarly", { roundId }, { id, role: "owner" });
    for (const id of ["admin", "alice"])
      await assert.rejects(close(id), /Only the Owner/);
    await assert.rejects(close("owner", "today"), /currently open for voting/);
    await assert.rejects(client.execute(
      "INSERT INTO round_closures SELECT id,'admin',ends,CAST(unixepoch('subsec')*1000 AS INTEGER) FROM rounds WHERE id='vote'",
    ), /Only the Owner/);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM round_closures")).n, 0);
    await Promise.all([close("owner"), close("owner")]);
    const closed = await server.one("SELECT * FROM rounds WHERE id='vote'");
    assert.ok(closed.finalized);
    assert.ok(closed.ends < now + 120000 && closed.ends <= Date.now());
    assert.equal((await server.one("SELECT original_ends FROM round_closures")).original_ends, now + 120000);
    assert.equal((await server.feed("vote", "bob")).entries[0].score, 3);
    await assert.rejects(server.mutate("vote", { roundId: "vote", choices: ["entry", null, null] }, { id: "bob" }), /Voting is closed/);
    await assert.rejects(client.execute("UPDATE ballots SET choices='[null,null,null]' WHERE round_id='vote'"), /Voting window closed/);
    await close("owner");
    await server.finalizeDueRounds();
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM results")).n, 1);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM ledger WHERE kind='voting'")).n, 1);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM audit WHERE action='owner_close_voting'")).n, 1);
    assert.equal((await server.one("SELECT finalized FROM rounds WHERE id='today'")).finalized, null);
    await assert.rejects(client.execute("UPDATE rounds SET ends=ends-1 WHERE id='vote'"), /immutable/);
  } finally {
    client.close();
  }
});

test("live games queue unlimited same-day prompts, guard host actions and start each prompt exactly once", async () => {
  const client = await fresh();
  try {
    await client.batch([
      "INSERT INTO profiles VALUES('owner','Host','player',0),('alice','Alice','player',0),('bob','Bob','player',0)",
      "INSERT INTO auth_identities VALUES('google','host-subject','owner',1)",
      "INSERT INTO google_accounts VALUES('host-subject','owner','host@example.com',1)",
      "INSERT INTO staff_roles VALUES('owner','owner','host-subject','owner',1)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0)",
      "INSERT INTO auth_users(id,name,image) VALUES('alice','Alice','https://example.com/google-avatar.png')",
    ], "write");
    const mutate = (action, values = {}, id = "owner") => server.mutate(action, values, { id });
    await assert.rejects(mutate("createGame", { name: "Party" }, "bob"), /Administrator/);
    await Promise.all([mutate("createGame", { name: "Party" }), mutate("createGame", { name: "Party" })]);
    const state = await server.state("owner");
    const sessionId = state.liveGame.session.id;
    assert.deepEqual(state.liveGame.settings, { submission_seconds: 120, voting_seconds: 60 });
    const queue = (key, content) => mutate("queuePrompt", { sessionId, key, content });
    await Promise.all([queue("a", "First secret prompt"), queue("a", "First secret prompt")]);
    await queue("b", "Second secret prompt");
    await queue("c", "Third secret prompt");
    let game = (await server.state("owner")).liveGame;
    assert.equal(game.queue.length, 3);
    const [first, second, third] = game.queue;
    const playerGame = (await server.state("alice")).liveGame;
    assert.ok(!JSON.stringify(playerGame).includes("secret prompt"));
    assert.deepEqual(playerGame.leaderboard, []);
    await assert.rejects(mutate("startNextPrompt", { sessionId, queueId: first.id }, "bob"), /Administrator/);
    await assert.rejects(mutate("startNextPrompt", { sessionId, queueId: third.id }), /first waiting/);
    await mutate("moveQueuedPrompt", { sessionId, queueId: second.id, direction: "up" });
    assert.equal((await server.state("owner")).liveGame.queue[0].id, second.id);
    await mutate("moveQueuedPrompt", { sessionId, queueId: second.id, direction: "down" });
    await mutate("removeQueuedPrompt", { sessionId, queueId: third.id });
    const start = () => mutate("startNextPrompt", { sessionId, queueId: first.id });
    for (const id of ["alice", "bob"]) {
      await mutate("joinLobby", { sessionId }, id);
      await mutate("setLobbyReady", { sessionId, ready: true }, id);
    }
    await Promise.all([start(), start(), start()]);
    let round = await server.one("SELECT * FROM rounds");
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM rounds")).n, 1);
    assert.equal(round.closes - round.opens, 120000);
    assert.equal(round.ends - round.closes, 60000);
    assert.equal(round.daily_date, null);
    const originalConfig = round.config;
    await mutate("liveSettings", { submission_seconds: 90, voting_seconds: 30 });
    assert.equal((await server.one("SELECT config FROM rounds")).config, originalConfig);
    await assert.rejects(mutate("liveSettings", { submission_seconds: 0, voting_seconds: 60 }), /durations/);
    await assert.rejects(mutate("startNextPrompt", { sessionId, queueId: second.id }), /current round/);
    await assert.rejects(mutate("endGame", { sessionId }), /current round/);
    const alice = (await server.state("alice")).social;
    const border = { color: "#abcdef", style: "dashed", width: 4, radius: 12, glow: true, frame: "cosmic" };
    const profile = { revision: alice.profileRevision, appearance: { ...alice.profile.appearance, name: "Alice", responseBorder: border },
      equipped: { theme: "", frame: "", profile_effect: "", banner_pattern: "", title: "", badges: [] } };
    await mutate("saveProfile", profile, "alice");
    await assert.rejects(mutate("saveProfile", { ...profile, appearance: { ...profile.appearance, responseBorder: { ...border, color: "url(javascript:bad)" } } }, "alice"), /response border/);
    await mutate("submit", { roundId: round.id, content: "My first party response" }, "alice");
    const submission = await server.one("SELECT * FROM submissions");
    assert.deepEqual(JSON.parse((await server.one("SELECT border FROM submission_presentation")).border), border);
    const updatedProfile = (await server.state("alice")).social;
    await mutate("saveProfile", { ...profile, revision: updatedProfile.profileRevision,
      appearance: { ...profile.appearance, responseBorder: { ...border, frame: "blossom" } } }, "alice");
    assert.deepEqual(JSON.parse((await server.one("SELECT border FROM submission_presentation")).border), border, "Changing a profile does not rewrite an existing submitted frame");
    assert.deepEqual((await server.feed(round.id, "bob")).entries, []);
    await client.execute("DROP TRIGGER round_snapshot"); // Move fixture through real server-enforced boundaries.
    await client.execute({ sql: "UPDATE rounds SET closes=? WHERE id=?", args: [Date.now() - 10, round.id] });
    await assert.rejects(mutate("submit", { roundId: round.id, content: "Too late" }, "bob"), /closed/);
    const anonymous = (await server.feed(round.id, "bob")).entries[0];
    assert.deepEqual(anonymous.responseBorder, border);
    assert.deepEqual(Object.keys(anonymous).sort(), ["content", "has_media", "id", "responseBorder"]);
    assert.deepEqual((await server.state("bob")).liveGame.leaderboard, []);
    await mutate("vote", { roundId: round.id, choices: [submission.id, null, null] }, "bob");
    await client.execute({ sql: "UPDATE rounds SET ends=? WHERE id=?", args: [Date.now() - 10, round.id] });
    await assert.rejects(mutate("vote", { roundId: round.id, choices: [submission.id, null, null] }, "bob"), /closed/);
    await Promise.all([server.finalizeDueRounds(), server.finalizeDueRounds()]);
    const result = (await server.feed(round.id, "bob")).entries[0];
    assert.equal(result.score, 3);
    assert.equal(result.profile.appearance.avatar, "https://example.com/google-avatar.png");
    game = (await server.state("bob")).liveGame;
    assert.equal(game.leaderboard[0].score, 3);
    assert.equal(game.leaderboard[0].profile.name, "Alice");
    await Promise.all([start(), start()]); // Retrying the previous prompt cannot advance the queue.
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM rounds")).n, 1);
    await mutate("startNextPrompt", { sessionId, queueId: second.id });
    round = await server.one("SELECT * FROM rounds ORDER BY opens DESC LIMIT 1");
    assert.equal(round.closes - round.opens, 90000);
    assert.equal(round.ends - round.closes, 30000);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM rounds WHERE daily_date IS NULL")).n, 2);
    await mutate("cancel", { id: round.id });
    await mutate("endGame", { sessionId });
    assert.equal((await server.state("bob")).liveGame.session.status, "ended");
    assert.equal((await server.state("bob")).liveGame.leaderboard[0].score, 3);
    await mutate("createGame", { name: "New game" });
    assert.deepEqual((await server.state("bob")).liveGame.leaderboard, []);
    assert.equal((await server.feed(result.round_id, "bob")).gameLeaderboard[0].score, 3);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM results")).n, 1);
  } finally { client.close(); }
});

test("lobby joins and readiness are private to the authenticated player, gate the first start and lock with the roster", async () => {
  const client = await fresh();
  try {
    await client.batch([
      "INSERT INTO profiles VALUES('owner','Host','player',0),('alice','Alice','player',0),('bob','Bob','player',0),('outsider','Outsider','player',0)",
      "INSERT INTO wallets VALUES('alice',0),('bob',0),('outsider',0)",
      "INSERT INTO ledger VALUES('gift','outsider',NULL,'admin',100,'test',0)",
      "INSERT INTO auth_identities VALUES('google','host-subject','owner',1)",
      "INSERT INTO google_accounts VALUES('host-subject','owner','host@example.com',1)",
      "INSERT INTO staff_roles VALUES('owner','owner','host-subject','owner',1)",
      "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('word','Word','More words','Type',5,'word_limit',15)",
    ], "write");
    const mutate = (action, fields, id = "owner") => server.mutate(action, fields, { id });
    await mutate("createGame", { name: "Lobby game" });
    const sessionId = (await server.state("owner")).liveGame.session.id;
    await mutate("queuePrompt", { sessionId, key: "one", content: "A lobby prompt" });
    const queueId = (await server.state("owner")).liveGame.queue[0].id;
    const start = () => mutate("startNextPrompt", { sessionId, queueId });
    await assert.rejects(start(), /all joined players are ready/);
    await assert.rejects(mutate("setLobbyReady", { sessionId, ready: true }, "alice"), /Join/);
    await assert.rejects(mutate("joinLobby", { sessionId: "forged" }, "alice"), /closed/);
    await Promise.all([mutate("joinLobby", { sessionId, userId: "bob" }, "alice"), mutate("joinLobby", { sessionId }, "alice")]);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM game_lobby_members")).n, 1);
    await mutate("setLobbyReady", { sessionId, ready: true }, "alice");
    await mutate("joinLobby", { sessionId }, "alice");
    assert.equal((await server.state("alice")).liveGame.lobby.ready, true, "Retrying join preserves readiness");
    await mutate("joinLobby", { sessionId }, "bob");
    let lobby = (await server.state("owner")).liveGame.lobby;
    assert.equal(lobby.members.length, 2);
    assert.equal(lobby.allReady, false);
    assert.equal(lobby.members.find((m) => m.name === "Alice").ready, true);
    assert.deepEqual(Object.keys(lobby.members[0]).sort(), ["avatar", "honors", "name", "own", "ready"]);
    assert.equal(lobby.joined, false, "The host can host without being a player");
    await assert.rejects(start(), /all joined players are ready/);
    await assert.rejects(mutate("setLobbyReady", { sessionId, ready: "yes" }, "bob"), /ready or not ready/);
    await mutate("setLobbyReady", { sessionId, ready: true, userId: "alice" }, "bob");
    assert.equal((await server.state("bob")).liveGame.lobby.ready, true);
    await mutate("leaveLobby", { sessionId, userId: "alice" }, "bob");
    assert.equal((await server.state("alice")).liveGame.lobby.joined, true);
    assert.equal((await server.state("bob")).liveGame.lobby.joined, false);
    await mutate("joinLobby", { sessionId }, "bob");
    assert.equal((await server.state("bob")).liveGame.lobby.ready, false);
    await mutate("setLobbyReady", { sessionId, ready: true }, "bob");
    assert.equal((await server.state("owner")).liveGame.lobby.allReady, true);
    const raced = await Promise.allSettled([start(), mutate("setLobbyReady", { sessionId, ready: false }, "bob")]);
    const started = (await server.one("SELECT COUNT(*) AS n FROM rounds")).n;
    const bobReady = (await server.one("SELECT ready FROM game_lobby_members WHERE user_id='bob'")).ready;
    if (started) {
      assert.equal(bobReady, 1, "A concurrent readiness change cannot undo readiness after start");
      assert.equal(raced[1].status, "rejected");
    } else {
      assert.equal(bobReady, 0);
      assert.equal(raced[0].status, "rejected");
      await mutate("setLobbyReady", { sessionId, ready: true }, "bob");
    }
    await Promise.all([start(), start()]);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM rounds")).n, 1);
    lobby = (await server.state("alice")).liveGame.lobby;
    assert.equal(lobby.open, false);
    assert.equal(lobby.started, true);
    await assert.rejects(mutate("joinLobby", { sessionId }, "outsider"), /closed/);
    await assert.rejects(mutate("leaveLobby", { sessionId }, "alice"), /closed/);
    await assert.rejects(mutate("setLobbyReady", { sessionId, ready: false }, "bob"), /closed/);
    await assert.rejects(client.execute("UPDATE game_lobby_members SET ready=0 WHERE user_id='alice'"), /locked/);
    const roundId = (await server.one("SELECT id FROM rounds")).id;
    await assert.rejects(mutate("submit", { roundId, content: "Trying to skip the lobby" }, "outsider"), /Join the lobby/);
    await assert.rejects(mutate("purchase", { key: "bypass", itemId: "word", revision: 1, activateRoundId: roundId }, "outsider"), /Join the lobby/);
    assert.equal((await server.one("SELECT balance FROM wallets WHERE user_id='outsider'")).balance, 100);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM purchases")).n, 0);
    await mutate("submit", { roundId, content: "A legitimate player response" }, "alice");
    const entry = await server.one("SELECT id FROM submissions");
    await client.execute("DROP TRIGGER round_snapshot");
    await client.execute({ sql: "UPDATE rounds SET closes=? WHERE id=?", args: [Date.now() - 10, roundId] });
    await assert.rejects(mutate("vote", { roundId, choices: [entry.id,null,null] }, "outsider"), /Join the lobby/);
    await mutate("vote", { roundId, choices: [entry.id,null,null] }, "bob");
    await mutate("cancel", { id: roundId });
    await mutate("endGame", { sessionId });
    await mutate("createGame", { name: "Another game" });
    assert.deepEqual((await server.state("alice")).liveGame.lobby.members, []);
  } finally { client.close(); }
});

test("previously started games keep their existing participation without requiring retroactive lobby membership", async () => {
  const client = await fresh();
  try {
    const { DEFAULTS } = await import("../.test-runtime/platform/rules.mjs");
    const now = Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('alice','Alice','player',0)",
      "INSERT INTO wallets VALUES('alice',0)",
      { sql: "INSERT INTO game_sessions(id,name,created) VALUES('legacy','Existing game',?)", args: [now] },
      { sql: "INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('legacy-round',1,'Legacy prompt',?,?,?,?)", args: [now-1000,now+60000,now+120000,JSON.stringify(DEFAULTS)] },
      "INSERT INTO game_queue(id,session_id,prompt,position,round_id) VALUES('legacy-q','legacy','Legacy prompt',1,'legacy-round')",
    ], "write");
    await server.mutate("submit", { roundId: "legacy-round", content: "My existing game still works" }, { id: "alice" });
    const game = (await server.state("alice")).liveGame;
    assert.equal(game.session.lobby_enabled, 0);
    assert.equal(game.lobby.open, false);
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM submissions")).n, 1);
  } finally { client.close(); }
});

test("illustrated frames use only allowed assets, keep transparent centers and preserve legacy borders", async () => {
  const { ART_FRAMES, BORDER_DEFAULT, validateResponseBorder, safeResponseBorder } = await import("../.test-runtime/platform/response-style.mjs");
  assert.deepEqual(validateResponseBorder(BORDER_DEFAULT), BORDER_DEFAULT);
  for (const frame of ART_FRAMES) {
    const border = validateResponseBorder({ ...BORDER_DEFAULT, frame: frame.id });
    assert.equal(border.frame, frame.id);
    const file = `public/response-frames/${frame.id}.webp`;
    const meta = await sharp(file).metadata();
    assert.equal(meta.hasAlpha, true);
    const center = await sharp(file).extract({ left: Math.floor(meta.width/2)-20, top: Math.floor(meta.height/2)-20, width: 40, height: 40 }).raw().toBuffer({resolveWithObject:true});
    // Generated art may have 1/255 alpha noise; CSS nine-slice omits the center entirely.
    for (let i=3;i<center.data.length;i+=center.info.channels) assert.ok(center.data[i] <= 1, "The response center must remain transparent");
  }
  for (const frame of ["https://example.com/frame.webp", "../../private", "cosmic; background:url(bad)", "unknown", 1]) {
    assert.throws(() => validateResponseBorder({ ...BORDER_DEFAULT, frame }), /valid response border/);
    assert.deepEqual(safeResponseBorder({ ...BORDER_DEFAULT, frame }), BORDER_DEFAULT);
  }
});

test("free catch-up drops use lower game standings exactly once while podium honors grant without changing votes or currency", async () => {
  const client=await fresh();
  try {
    const { assertPlayerAction, validateRewardRules }=await import("../.test-runtime/platform/game-rewards.mjs");
    assert.throws(()=>assertPlayerAction("purchase"),/shop is closed/);
    assert.throws(()=>validateRewardRules({lowerPercent:0}),/catch-up/);
    await client.batch([
      "INSERT INTO profiles VALUES('host','Host','player',0),('a','Alice','player',0),('b','Bob','player',0),('c','Cara','player',0),('d','Dave','player',0)",
      "INSERT INTO wallets VALUES('a',0),('b',0),('c',0),('d',0)",
      "INSERT INTO auth_identities VALUES('google','host-google','host',1)",
      "INSERT INTO google_accounts VALUES('host-google','host','host@example.com',1)",
      "INSERT INTO staff_roles VALUES('host','owner','host-google','host',1)",
      "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('word','Free words','A catch-up test','Type',80,'word_limit',15)",
    ],"write");
    const act=(action,b={},id="host")=>server.mutate(action,b,{id});
    await act("createGame",{name:"Comeback game"});
    const sessionId=(await server.state("host")).liveGame.session.id;
    await act("queuePrompt",{sessionId,key:"first",content:"First prompt"});
    await act("queuePrompt",{sessionId,key:"second",content:"Second prompt"});
    const queues=(await server.state("host")).liveGame.queue;
    for(const id of ["a","b","c","d"]){await act("joinLobby",{sessionId},id);await act("setLobbyReady",{sessionId,ready:true},id);}
    await act("startNextPrompt",{sessionId,queueId:queues[0].id});
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM powerup_drops")).n,0);
    const first=(await server.one("SELECT id FROM rounds")).id;
    for(const id of ["a","b","c","d"])await act("submit",{roundId:first,content:"Response by "+id},id);
    const entries=await server.all("SELECT id,user_id FROM submissions");
    const entry=(user)=>entries.find(s=>s.user_id===user).id;
    await client.execute("DROP TRIGGER round_snapshot");
    await client.execute({sql:"UPDATE rounds SET closes=? WHERE id=?",args:[Date.now()-10,first]});
    for(const [id,choices] of [["a",["b","c","d"]],["b",["a","c","d"]],["c",["a","b","d"]],["d",["a","b","c"]]])
      await act("vote",{roundId:first,choices:choices.map(entry)},id);
    await client.execute({sql:"UPDATE rounds SET ends=? WHERE id=?",args:[Date.now()-10,first]});
    await Promise.all([server.finalizeDueRounds(),server.finalizeDueRounds()]);
    const results=(await server.feed(first,"host")).entries;
    assert.deepEqual(results.map(s=>s.score),[9,7,5,3]);
    assert.equal(results[0].profile.honors.badge.id,"top-response");
    assert.equal(results[0].profile.honors.title.id,"prompt-winner-title");
    assert.equal(results[1].profile.honors.badge.id,"silver-response");
    assert.equal(results[2].profile.honors.badge.id,"bronze-response");
    const oldLedger=await server.all("SELECT * FROM ledger ORDER BY id");
    const start=()=>act("startNextPrompt",{sessionId,queueId:queues[1].id});
    await Promise.all([start(),start(),start()]);
    const drops=await server.all("SELECT * FROM powerup_drops ORDER BY user_id");
    assert.deepEqual(drops.map(d=>d.user_id),["c","d"]);
    assert.deepEqual(drops.map(d=>d.quantity),[1,1]);
    assert.deepEqual((await server.all("SELECT user_id,quantity FROM inventory ORDER BY user_id")),[{user_id:"c",quantity:1},{user_id:"d",quantity:1}]);
    assert.deepEqual(await server.all("SELECT * FROM ledger ORDER BY id"),oldLedger);
    await start();
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM powerup_drops")).n,2);
    await act("dismissPowerupDrop",{id:drops[0].id},"a");
    assert.equal((await server.state("c")).dropNotices.length,1);
    await act("dismissPowerupDrop",{id:drops[0].id},"c");
    assert.equal((await server.state("c")).dropNotices.length,0);
    await assert.rejects(client.execute("UPDATE powerup_drops SET quantity=5"),/immutable/);
    const current=(await server.one("SELECT id FROM rounds ORDER BY opens DESC LIMIT 1")).id;
    await act("activate",{roundId:current,itemId:"word",revision:1},"c");
    assert.equal((await server.one("SELECT quantity FROM inventory WHERE user_id='c'")).quantity,0);
    assert.equal((await server.one("SELECT quantity FROM inventory WHERE user_id='d'")).quantity,1);
    assert.equal((await server.feed(first,"host")).entries[0].score,9);
    await assert.rejects(act("rewardSettings",{rules:{dropsEnabled:false,lowerPercent:50,quantity:1,podiumEnabled:true,podiumMinEntries:2}},"a"),/Administrator/);
  } finally {client.close();}
});

test("catch-up eligibility leaves players tied for first without drops", async()=>{
  const client=await fresh();
  try {
    const {catchupDropStatements,REWARD_DEFAULTS}=await import("../.test-runtime/platform/game-rewards.mjs");
    const {DEFAULTS}=await import("../.test-runtime/platform/rules.mjs");
    const now=Date.now();
    await client.batch([
      "INSERT INTO profiles VALUES('a','A','player',0),('b','B','player',0)",
      "INSERT INTO game_sessions(id,name,status,created) VALUES('s','Tie game','ended',1)",
      {sql:"INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('r',1,'Tie',?,?,?,?)",args:[now-3000,now+60000,now+120000,JSON.stringify(DEFAULTS)]},
      "INSERT INTO game_queue(id,session_id,prompt,position,round_id) VALUES('q','s','Tie',1,'r')",
      "INSERT INTO submissions VALUES('a-entry','r','a','Same score',1),('b-entry','r','b','Another response',1)",
      "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('w','Word','Words','Type',1,'word_limit',15)",
    ],"write");
    await client.execute("DROP TRIGGER round_snapshot");
    await client.execute({sql:"UPDATE rounds SET closes=?,ends=? WHERE id='r'",args:[now-2000,now-1000]});
    await server.finalizeDueRounds();
    assert.deepEqual(await catchupDropStatements(globalThis.__platformDb,"s","future",REWARD_DEFAULTS),[]);
  }finally{client.close();}
});

test("real libSQL write batches roll back all operations and reject concurrent overspending", async () => {
  const client = await fresh();
  const db = globalThis.__platformDb;
  try {
    await client.batch(
      [
        "INSERT INTO profiles VALUES('alice','alice','player',0)",
        "INSERT INTO wallets VALUES('alice',0)",
        "INSERT INTO ledger VALUES('grant','alice',NULL,'admin',100,'test',0)",
        "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('word','word','placeholder','Type',80,'word_limit',15)",
      ],
      "write",
    );
    const outcomes = await Promise.allSettled(
      ["one", "two"].map((key) =>
        server.mutate(
          "purchase",
          { itemId: "word", key, revision: 1 },
          { id: "alice" },
        ),
      ),
    );
    assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(
      (
        await db
          .prepare("SELECT balance FROM wallets WHERE user_id=?")
          .bind("alice")
          .first()
      ).balance,
      20,
    );
    assert.equal(
      (
        await db
          .prepare("SELECT SUM(amount) AS total FROM ledger WHERE user_id=?")
          .bind("alice")
          .first()
      ).total,
      20,
    );
    await assert.rejects(
      db.batch([
        db.prepare(
          "UPDATE profiles SET name='should rollback' WHERE id='alice'",
        ),
        db.prepare("INSERT INTO inventory VALUES('bad','alice','word',-1)"),
      ]),
      /CHECK/,
    );
    assert.equal(
      (await db.prepare("SELECT name FROM profiles WHERE id='alice'").first())
        .name,
      "alice",
    );
  } finally {
    client.close();
  }
});
test("server setup uses explicit GitHub owner configuration and never grants first-visitor ownership", async () => {
  const client = await fresh(),
    previous = process.env.OWNER_GITHUB_ID;
  process.env.OWNER_GITHUB_ID = "123";
  try {
    const stranger = await server.setup({
      userId: "github:999",
      githubId: "999",
      displayName: "First visitor",
    });
    assert.equal(stranger.role, "player");
    const owner = await server.setup({
      userId: "github:123",
      githubId: "123",
      displayName: "Owner",
    });
    assert.equal(owner.role, "player");
    await client.batch(
      [
        "INSERT INTO auth_identities VALUES('github','123','github:123',1)",
        "INSERT INTO auth_identities VALUES('google','google-owner','github:123',1)",
        "INSERT INTO google_accounts VALUES('google-owner','github:123','owner@example.com',1)",
      ],
      "write",
    );
    const { bootstrapOwner } = await import("../lib/access.ts");
    await bootstrapOwner(adaptClient(client), "123");
    assert.equal(
      (
        await server.setup({
          userId: "github:123",
          githubId: "123",
          displayName: "Owner",
        })
      ).role,
      "owner",
    );
    assert.equal(
      (
        await client.execute(
          "SELECT COUNT(*) AS n FROM staff_roles WHERE role='owner'",
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await client.execute(
          "SELECT balance FROM wallets WHERE user_id='github:123'",
        )
      ).rows[0].balance,
      100,
    );
    await server.setup({
      userId: "github:123",
      githubId: "123",
      displayName: "Owner",
    });
    assert.equal(
      (
        await client.execute(
          "SELECT balance FROM wallets WHERE user_id='github:123'",
        )
      ).rows[0].balance,
      100,
    );
    assert.equal((await server.one("SELECT COUNT(*) AS n FROM rounds")).n, 0, "First setup must not open an automatic daily demo round");
    process.env.OWNER_GITHUB_ID = "456";
    const retired = await server.setup({
      userId: "github:123",
      githubId: "123",
      displayName: "Former owner",
    });
    assert.equal(retired.role, "owner");
  } finally {
    if (previous === undefined) delete process.env.OWNER_GITHUB_ID;
    else process.env.OWNER_GITHUB_ID = previous;
    client.close();
  }
});
test("GitHub access defaults to owner-only and uses stable numeric verified subjects", () => {
  const env = { OWNER_GITHUB_ID: "123" };
  assert.equal(githubSubject("es6453-bot"), null);
  assert.equal(githubSubject("123"), "123");
  assert.equal(isOwner("123", env), true);
  assert.equal(isOwner("456", env), false);
  assert.equal(isAllowedPlayer("456", env), false);
  assert.equal(
    isAllowedPlayer("456", { ...env, ALLOWED_GITHUB_IDS: "456,789" }),
    true,
  );
  assert.equal(
    isAllowedPlayer("456", { ...env, ALLOWED_GITHUB_IDS: "*" }),
    true,
  );
  assert.equal(isAllowedPlayer("456", { ALLOWED_GITHUB_IDS: "*" }), false);
});
async function snapshotOf(client) {
  const names = (
    await client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_app_migrations','auth_identities','auth_users','player_handles','auth_verification_tokens','auth_link_tokens','auth_rate_limits','google_accounts','staff_roles','admin_invitations','player_suspensions','submission_media','response_comments','response_awards','response_reactions','achievement_notifications','powerup_reservations','round_closures','game_sessions','game_queue','game_session_settings','submission_presentation','game_lobby_members','game_reward_settings','powerup_drops','progress_reset_archives')",
    )
  ).rows.map((x) => x.name);
  const tables = {};
  for (const name of names) {
    const result = await client.execute(`SELECT * FROM "${name}"`);
    tables[name] = {
      columns: result.columns,
      rows: result.rows.map((row) =>
        Object.fromEntries(result.columns.map((column, i) => [column, row[i]])),
      ),
    };
  }
  return {
    format: "estergram-sites-export-v1",
    project_id: "test-source",
    exported_at: new Date().toISOString(),
    tables,
  };
}
test("data restore preserves accounting, existing owner identity and immutable triggers; retries cannot merge", async () => {
  const source = await fresh(),
    oldOwner = process.env.OWNER_GITHUB_ID;
  process.env.OWNER_GITHUB_ID = "123";
  let target;
  try {
    await server.setup({
      userId: "legacy-owner",
      githubId: "123",
      displayName: "Existing owner",
    });
    await source.execute("UPDATE profiles SET role='admin'"); // Original Sites backup marks the legacy owner as admin.
    const snapshot = await snapshotOf(source);
    target = createClient({ url: "file::memory:" });
    await migrate(target);
    const result = await restoreSnapshot(target, snapshot, "123");
    assert.ok(result.rows > 0);
    assert.equal(
      (
        await target.execute(
          "SELECT balance FROM wallets WHERE user_id='legacy-owner'",
        )
      ).rows[0].balance,
      100,
    );
    assert.equal(
      (
        await target.execute(
          "SELECT user_id FROM auth_identities WHERE provider='github' AND subject='123'",
        )
      ).rows[0].user_id,
      "legacy-owner",
    );
    await assert.rejects(
      target.execute("UPDATE ledger SET amount=999"),
      /immutable/,
    );
    await assert.rejects(
      restoreSnapshot(target, snapshot, "123"),
      /empty migrated database/,
    );
    assert.equal(
      (await target.execute("SELECT COUNT(*) AS n FROM ledger")).rows[0].n,
      1,
    );
  } finally {
    if (oldOwner === undefined) delete process.env.OWNER_GITHUB_ID;
    else process.env.OWNER_GITHUB_ID = oldOwner;
    source.close();
    target?.close();
  }
});
test("short-session migration rescales custom tiers and future rewards without rewriting recorded scores", async () => {
  const { readFile } = await import("node:fs/promises");
  const client = createClient({url:"file::memory:"});
  try {
    // Apply all older migrations, seed owner-authored content, then apply only the new one.
    const directory=resolve(".test-runtime/platform/pre-short-game");
    mkdirSync(directory,{recursive:true});
    const { readdir, copyFile }=await import("node:fs/promises");
    for(const name of await readdir("drizzle"))if(/^\d{4}_.*\.sql$/.test(name)&&!name.startsWith("0021_"))await copyFile(`drizzle/${name}`,`${directory}/${name}`);
    await migrate(client,pathToFileURL(directory+"/"));
    const {DEFAULTS}=await import("../lib/rules.ts");
    await client.execute({sql:"INSERT INTO settings VALUES(1,?,1)",args:[JSON.stringify(DEFAULTS)]});
    for(let i=0;i<15;i++)await client.execute({sql:"INSERT INTO tiers(id,name,description,icon,color,color_end,threshold,sort_order) VALUES(?,?,'Owner description','X','#111111','#222222',?,?)",args:[`custom${i}`,`Custom ${i}`,i*10000,i]});
    await client.execute({sql:"INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES('old',1,'Existing',1,2,3,?)",args:[JSON.stringify(DEFAULTS)]});
    const old=JSON.stringify((await client.execute("SELECT * FROM rounds")).rows);
    await migrate(client);
    assert.equal(JSON.stringify((await client.execute("SELECT * FROM rounds")).rows),old);
    assert.equal((await migrate(client)).applied,0);
    const tiers=(await client.execute("SELECT * FROM tiers ORDER BY threshold")).rows;
    assert.equal(tiers[0].threshold,0);assert.equal(tiers.at(-1).threshold,600);
    assert.equal(new Set(tiers.map(t=>t.threshold)).size,15);
    assert.ok(tiers.every((t,i)=>t.name===`Custom ${i}`&&t.description==='Owner description'));
    const rules=JSON.parse((await client.execute("SELECT data FROM settings")).rows[0].data);
    assert.deepEqual(rules.votePoints,[5,3,1]);assert.deepEqual(rules.followers,[100,70,50,35,25,15,10]);
    // A malformed band cannot bypass the backend configuration validator.
    const {validateRules}=await import("../lib/rules.ts");
    assert.throws(()=>validateRules({...rules,followerBands:[0.7,0.4]}));
    assert.match(await readFile("drizzle/0021_short_game_progression.sql","utf8"),/Reset archives are immutable/);
  }finally{client.close();}
});

test("5–7 prompt sessions reward 10–12 players once, unlock same-sitting badges, and reset safely", async()=>{
  const {SHORT_GAME_RULES,followers}=await import("../lib/rules.ts");
  const social=await import("../.test-runtime/platform/social.mjs");
  for(const [players,roundCount] of [[10,5],[11,6],[12,7]]){
    const client=await fresh();
    try{
      const rules={...SHORT_GAME_RULES,rewardRules:{dropsEnabled:true,lowerPercent:50,quantity:1,podiumEnabled:true,podiumMinEntries:5}};
      await client.execute({sql:"UPDATE settings SET data=? WHERE id=1",args:[JSON.stringify(rules)]});
      await client.batch([
        "INSERT INTO game_sessions(id,name,created,lobby_enabled) VALUES('game','Session',1,0)",
        "INSERT INTO prompts(id,content,state) VALUES('saved','Keep this prompt','draft')",
        "INSERT INTO catalog(id,name,description,icon,cost,effect,parameter) VALUES('item','Owner power-up','Keep me','Zap',0,'word_limit',15)",
        "DROP TRIGGER submission_insert_window","DROP TRIGGER ballot_insert_window",
      ],"write");
      for(let i=0;i<players;i++){
        const user=`p${String(i).padStart(2,'0')}`;
        await client.batch([
          {sql:"INSERT INTO profiles(id,name) VALUES(?,?)",args:[user,user]},
          {sql:"INSERT INTO wallets VALUES(?,0)",args:[user]},
          {sql:"INSERT INTO ledger VALUES(?,?,NULL,'starting',100,'test',0)",args:[`start:${user}`,user]},
        ],"write");
        await social.ensureSocialProfile(globalThis.__platformDb,user);
      }
      await client.batch([
        "INSERT INTO auth_users(id,name) VALUES('p00','Owner')",
        "INSERT INTO auth_identities VALUES('google','verified-owner','p00',1)",
        "INSERT INTO google_accounts VALUES('verified-owner','p00','owner@example.com',1)",
        "INSERT INTO staff_roles VALUES('p00','owner','verified-owner','p00',1)",
      ],"write");
      const guards=await client.execute("SELECT sql FROM sqlite_master WHERE name IN ('submission_update_window','results_no_update','ledger_no_update','catchup_drop_no_delete') ORDER BY name");
      for(let r=0;r<roundCount;r++){
        const roundId=`round${r}`, now=Date.now();
        await client.execute({sql:"INSERT INTO rounds(id,number,prompt,opens,closes,ends,config) VALUES(?,?,'Prompt',?,?,?,?)",args:[roundId,r+1,now-3000,now-2000,now-1000,JSON.stringify(rules)]});
        await client.execute({sql:"INSERT INTO game_queue(id,session_id,prompt,position,round_id) VALUES(?,'game','Prompt',?,?)",args:[`q${r}`,r,roundId]});
        for(let i=0;i<players;i++){
          const user=`p${String(i).padStart(2,'0')}`;
          const choices=Array.from({length:players},(_,j)=>j).filter(j=>j!==i).slice(0,3).map(j=>`${roundId}:p${String(j).padStart(2,'0')}`);
          await client.batch([
            {sql:"INSERT INTO submissions VALUES(?,?,?,'A take',?)",args:[`${roundId}:${user}`,roundId,user,now-2500]},
            {sql:"INSERT INTO ballots VALUES(?,?,?,?,?)",args:[`b:${roundId}:${user}`,roundId,user,JSON.stringify(choices),now-1500]},
            {sql:"INSERT INTO receipts VALUES(?,?,?,'submission')",args:[`s:${roundId}:${user}`,user,roundId]},
            {sql:"INSERT INTO receipts VALUES(?,?,?,'voting')",args:[`v:${roundId}:${user}`,user,roundId]},
          ],"write");
        }
        const round=await server.one("SELECT * FROM rounds WHERE id=?",roundId);
        await Promise.all([server.finalize(round),server.finalize(round)]);
      }
      const perRound=Array.from({length:players},(_,i)=>followers(i+1,players,rules)).reduce((a,b)=>a+b,0);
      assert.equal((await server.one("SELECT SUM(followers) n FROM profiles")).n,perRound*roundCount);
      assert.equal((await server.one("SELECT followers FROM profiles WHERE id='p00'")).followers,100*roundCount);
      assert.equal((await server.one("SELECT balance FROM wallets WHERE user_id='p00'")).balance,100+25*roundCount);
      assert.equal((await server.one("SELECT score FROM results WHERE user_id='p00' LIMIT 1")).score,5*(players-1));
      await social.unlockCosmetics(globalThis.__platformDb,'p00');await social.unlockCosmetics(globalThis.__platformDb,'p00');
      assert.equal((await server.one("SELECT COUNT(*) n FROM cosmetic_ownership WHERE user_id='p00' AND item_id='sample-activity-badge'")).n,1);
      const profile=await social.publicProfile(globalThis.__platformDb,'p00');
      assert.equal(profile.honors.title.id,'prompt-winner-title');assert.equal(profile.honors.badge.id,'top-response');
      assert.equal(profile.tier.current.threshold,roundCount===5?450:600);
      assert.equal((await server.one("SELECT COUNT(*) n FROM daily_activity")).n,0,'Prompt participation must not require separate calendar days');
      if(players!==12)continue;
      await client.execute("INSERT INTO inventory VALUES('stock','p01','item',3)");
      const beforeLedger=(await client.execute("SELECT * FROM ledger ORDER BY id")).rows;
      const resetArgs={resetId:'launch-test',actor:'p00',backup:async()=>{}};
      await assert.rejects(resetProgress(client,{...resetArgs,actor:'p01'}),/Owner/);
      await assert.rejects(resetProgress(client,{...resetArgs,backup:async()=>{throw new Error('Backup failed');}}),/Backup failed/);
      assert.deepEqual((await client.execute("SELECT * FROM ledger ORDER BY id")).rows,beforeLedger);
      // A failure after deletes begin must restore every row, archive and trigger.
      await client.execute("CREATE TABLE reset_test_blocker(round_id TEXT REFERENCES rounds(id))");
      await client.execute("INSERT INTO reset_test_blocker VALUES('round0')");
      await assert.rejects(resetProgress(client,resetArgs),/FOREIGN KEY/);
      assert.deepEqual((await client.execute("SELECT * FROM ledger ORDER BY id")).rows,beforeLedger);
      assert.equal((await server.one("SELECT COUNT(*) n FROM progress_reset_archives")).n,0);
      assert.deepEqual((await client.execute("SELECT sql FROM sqlite_master WHERE name IN ('submission_update_window','results_no_update','ledger_no_update','catchup_drop_no_delete') ORDER BY name")).rows,guards.rows);
      await client.execute("DROP TABLE reset_test_blocker");
      let backup;
      const result=await resetProgress(client,{...resetArgs,backup:async(bytes)=>{backup=bytes;}});
      assert.equal(result.players,12);assert.equal(result.alreadyApplied,false);
      assert.equal((await server.one("SELECT SUM(balance) n FROM wallets")).n,1200);
      assert.equal((await server.one("SELECT SUM(followers) n FROM profiles")).n,0);
      for(const table of PROGRESS_TABLES)assert.equal((await server.one(`SELECT COUNT(*) n FROM "${table}"`)).n,table==='ledger'?12:0,table);
      assert.equal((await server.one("SELECT role FROM staff_roles")).role,'owner');
      assert.equal((await server.one("SELECT COUNT(*) n FROM profile_styles")).n,12);
      assert.equal((await server.one("SELECT content FROM prompts WHERE id='saved'")).content,'Keep this prompt');
      const archived=await server.one("SELECT * FROM progress_reset_archives");
      assert.equal(archived.checksum,createHash('sha256').update(backup).digest('hex'));
      const saved=JSON.parse(gunzipSync(backup).toString());
      assert.equal(saved.tables.ledger.length,beforeLedger.length);assert.equal(saved.tables.results.length,players*roundCount);
      assert.deepEqual(saved.tables.ledger.map(l=>[l.id,l.amount]).sort(),beforeLedger.map(l=>[l.id,l.amount]).sort());
      assert.deepEqual((await client.execute("SELECT sql FROM sqlite_master WHERE name IN ('submission_update_window','results_no_update','ledger_no_update','catchup_drop_no_delete') ORDER BY name")).rows,guards.rows);
      await assert.rejects(client.execute("UPDATE ledger SET amount=999"),/immutable/);
      await assert.rejects(client.execute("DELETE FROM progress_reset_archives"),/immutable/);
      await client.execute("INSERT INTO ledger VALUES('after-reset','p00',NULL,'admin',5,'new progress',0)");
      assert.equal((await resetProgress(client,resetArgs)).alreadyApplied,true);
      assert.equal((await server.one("SELECT balance FROM wallets WHERE user_id='p00'")).balance,105);
      await server.grantStartingLikes('p00');
      assert.equal((await server.one("SELECT balance FROM wallets WHERE user_id='p00'")).balance,105);
      assert.equal((await client.execute("PRAGMA foreign_key_check")).rows.length,0);
    }finally{client.close();}
  }
});

test("inconsistent backup restores roll back all copied data and restore target protections", async () => {
  const source = await fresh(),
    oldOwner = process.env.OWNER_GITHUB_ID;
  process.env.OWNER_GITHUB_ID = "123";
  let target;
  try {
    await server.setup({
      userId: "legacy",
      githubId: "123",
      displayName: "Owner",
    });
    await source.execute("UPDATE profiles SET role='admin'"); // Legacy Sites owner marker.
    const snapshot = await snapshotOf(source);
    snapshot.tables.wallets.rows[0].balance = 999;
    target = createClient({ url: "file::memory:" });
    await migrate(target);
    await assert.rejects(
      restoreSnapshot(target, snapshot, "123"),
      /balances do not match/,
    );
    assert.equal(
      (await target.execute("SELECT COUNT(*) AS n FROM profiles")).rows[0].n,
      0,
    );
    assert.ok(
      (
        await target.execute(
          "SELECT name FROM sqlite_master WHERE type='trigger' AND name='ledger_no_update'",
        )
      ).rows.length,
    );
  } finally {
    if (oldOwner === undefined) delete process.env.OWNER_GITHUB_ID;
    else process.env.OWNER_GITHUB_ID = oldOwner;
    source.close();
    target?.close();
  }
});
