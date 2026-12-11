import { mkdir, writeFile } from "node:fs/promises";
import { createClient } from "@libsql/client";
import { loadLocalEnvironment, databaseOptions } from "./environment.mjs";
import { resetProgress } from "./reset-progress-core.mjs";

loadLocalEnvironment();
const resetId = process.argv.find((x) => x.startsWith("--reset-id="))?.slice(11);
if (!process.argv.includes("--execute") || !resetId) throw new Error("Usage: node scripts/reset-progress.mjs --execute --reset-id=unique-name");
const client = createClient(databaseOptions());
try {
  const owners = (await client.execute({ sql: `SELECT s.user_id FROM staff_roles s JOIN auth_identities i ON i.user_id=s.user_id
    AND i.provider='github' AND i.subject=? WHERE s.role='owner'`, args: [process.env.OWNER_GITHUB_ID] })).rows;
  if (owners.length !== 1) throw new Error("Configured owner identity must match exactly one Owner.");
  const result = await resetProgress(client, { resetId, actor: owners[0].user_id, backup: async (bytes) => {
    await mkdir(".private-backups", { recursive: true });
    await writeFile(`.private-backups/${resetId}-${Date.now()}.json.gz`, bytes, { flag: "wx", mode: 0o600 });
  }});
  console.log(JSON.stringify(result));
} finally { client.close(); }
