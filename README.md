# Enstergram — Vercel edition

A live, prompt-by-prompt party game with free catch-up power-ups, placement honors, follower tiers, cosmetic profiles and a host dashboard.

## Short-session progression

Defaults target **5–7 prompts with 10–12 players**. Ranked ballots award **5 / 3 / 1 voting points**; total voting points determine the game leaderboard. Each eligible response earns **5 Likes**, voting earns **5 Likes**, and podium finishers earn an extra **15 / 10 / 5 Likes**. Brand Deal doubles eligible Likes only. Followers unlock cosmetics and tiers; badges, titles, and creator awards never add competitive points.

Follower rewards are exclusive: first **100**, second **70**, third **50**, then top **40%: 35**, top **70%: 25**, remaining players **15**, last place **10**. At least five entries are required for ranked currency/follower rewards. For six prompts, a mid-table player earns about **150 followers**, second place every time earns **420**, and six wins earn **600**. The launch migration rescales existing tiers in their existing order to **0–600 followers**, preserving owner-written names, images, and descriptions. Fresh sample tiers use 0 / 50 / 100 / 200 / 300 / 450 / 600. Subsequent edits in Creator studio remain authoritative.

Participation cosmetics now count **completed prompts with an official response**, rather than separate calendar days. A three-prompt badge can unlock in one sitting. The separate forgiving daily streak system remains available for longer-term achievements. Podium badges and the Prompt Winner title retain their placement requirements. Creator studio → Economy edits point values, follower bands, and Likes rewards; Profiles edits tier thresholds and cosmetic unlocks. Existing round snapshots retain their original rules.

An explicitly requested full progress reset is an **Owner-only local maintenance operation**, never a public API: `node scripts/reset-progress.mjs --execute --reset-id=unique-name`. It archives the original ledgers, results, inventory, earned cosmetics, streaks, sessions, and other gameplay records in an immutable, private compressed database archive and an ignored `.private-backups/` file before clearing progress transactionally. Everyone receives the configured starting Likes once, followers become zero, and game history, earned badges/titles, inventory, and streaks clear. Identities, administrator roles, handles, profile designs, prompts, item definitions, reward configuration, moderation restrictions, and audit history survive. Unsaved queued prompts become library drafts. Failure rolls back all changes and guards; retrying the same reset ID never resets new progress. Archives contain private player content and must never be committed or shared publicly.

## Catch-up drops and placement honors

The shop is closed. `/shop` redirects to `/inventory`, and the public API rejects purchases. Existing inventory, Likes, and transaction history are preserved. After the first scored prompt, the lower half of the overall game leaderboard receives one random enabled power-up when the next prompt starts. Players must have responded to the previous completed prompt. Point ties are treated equally, and players tied for first receive no drop. Drops are recorded and added to inventory in the same transaction as round creation; retries never repeat them. Unused items remain owned, and activation still uses one item per player per prompt before the submission deadline.

Positive-scoring podium responses earn permanent profile honors: first place earns **Top Response** and the **Prompt Winner** title, second earns **Silver Response**, and third earns **Podium Response**. Two responses are required by default. The highest earned placement badge and title appear beside names in profiles, lobbies, standings, and completed results; voting cards remain anonymous. New badge popups use the existing private achievement queue.

Staff configure the lower leaderboard percentage, drop quantity, and honor eligibility in **Creator studio → Live game → Comebacks and placement honors**. The enabled power-up catalog is the drop pool. Award labels, icons, images, and placement values are editable in **Profiles → Cosmetics**. Started prompts snapshot their honor rules. Historical scores and currency transactions never change.

## Hosting a live game

Each new game opens a **Game lobby** at `/lobby`. Players sign in, select **Join game**, and click **I’m ready**. The host sees the roster and ready counts in Creator studio → Live game. The first prompt requires at least one joined player and everyone ready. A host can run the game without joining as a player. Players can change readiness or leave until the first prompt starts, then the roster locks for the game. Previously started games continue with their existing participation.

Open **Creator studio → Live game**, create a game, and queue prompts. Write prompts directly or add reusable ones from **Prompts**. Reorder or remove waiting prompts at any time; there is no daily cap. **Start first prompt** opens 120 seconds of submissions followed immediately by 60 seconds of voting. These durations are configurable for future prompts in the host panel.

Players stay on **Play live** and automatically follow submissions → voting → results. The server enforces both deadlines and finalizes results idempotently on requests as well as through the existing scheduler. Results show a prompt leaderboard, overall game standings, profile pictures, and the existing score breakdown. They remain visible until staff click **Start next prompt**. **Finish game** preserves standings; creating another game starts fresh session totals without resetting accounts or lifetime progression.

Players customize their response box in **Profile → Edit → Response box**, choosing a preset or custom color, line style, thickness, corners, and glow. Save the profile, then submit or update the response. The submitted border is snapshotted; anonymous voting receives only safe styling, never profile metadata or pictures. Pictures appear with finalized results, using the custom avatar or Google account picture, with an initial fallback.

The free illustrated frame gallery includes **Enchanted Blossom**, **Neon Arcade**, **Deep Sea**, and **Cosmic Cat**, with original transparent artwork. Nine-slice rendering preserves corner illustrations on different response sizes. Classic adjustable borders remain available. Frame IDs are allowlisted server-side; clients cannot supply external frame URLs or CSS. Changing a profile frame does not change an already submitted response until the player updates that response.

This edition uses **Next.js 16, React 19, Auth.js and hosted libSQL**. Google, passwordless email and GitHub share the existing player database. Public guest browsing and practice require no account. See **[AUTH-SETUP.md](AUTH-SETUP.md)** to enable Google/email; their controls remain unavailable until configured. It runs on Vercel's Node.js runtime. It does not depend on Vinext, Cloudflare Worker bindings, Sites identity headers or `.openai/hosting.json`.

See [ADMIN-ACCESS.md](ADMIN-ACCESS.md) for Owner/Admin roles, verified account IDs, administrator management and server-side access controls.

## Deploy

Follow **[VERCEL-SETUP.md](VERCEL-SETUP.md)**. The production deployment needs a remote libSQL database, GitHub OAuth credentials, a session secret and the owner's numeric GitHub ID. The build validates configuration and applies checksum-tracked migrations. Without those service credentials, this is a tested source release, not a working hosted game.

To preserve the old game, restore the separate private backup into an empty database **before the first new sign-in**. The backup is deliberately excluded from this repository and source archive. The restore preserves ledger balances, rewards, history and owner identity without repeating insert-side accounting.

## Develop

Requirements: Node.js 24.x and pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
```

Copy `.env.example` to `.env.local`, configure your local GitHub OAuth application, and set a database URL. A local database can use `file:.data/estergram.sqlite` after creating `.data/`; Vercel must use a remote database.

```sh
pnpm db:migrate
pnpm dev
```

Use the URL printed by Next.js. Local development uses real GitHub sign-in; there is no mock account or trusted-header authentication bypass.

## Checks

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

The suite covers live queues and timers, concurrent host requests, standings, border validation, anonymous voting privacy, tiers, profiles, streaks, currency conservation, migration rollback, staff permissions and data restore integrity. Identity linking, concurrent usernames, one-use email tokens and guest privacy are covered too, including a real Auth.js magic-link flow with simulated delivery.

## Player and owner pages

| Page | Purpose |
| --- | --- |
| `/signin` | Google, passwordless email and existing GitHub sign-in |
| `/guest` | Public prompt/results preview and browser-local practice |
| `/onboarding` | Username choice for new players |
| `/account` | Link sign-in methods and change username |
| `/submit` | Current live prompt and response editor |
| `/vote` | Anonymous voting on the current prompt |
| `/results` | Final scores, raw/bonus breakdowns and revealed profiles |
| `/shop` | Redirects to the power-up bag; purchases are closed |
| `/inventory` | Owned consumables and activation confirmation |
| `/profile` and `/profile/edit` | Tiers, streaks, cosmetic collection and customization |
| `/admin` | Owner content, economy, inventory and profile-system editors |
| `/api/health` | Deployment readiness status, with no secret values |

Names, prompts, prices, effect parameters, tier thresholds, cosmetics and balance values are editable placeholders stored in the database. Owner access comes from `OWNER_GITHUB_ID`, never from being the first visitor. Blank `ALLOWED_GITHUB_IDS` restricts GitHub to the owner. Configured Google/email enable verified-player registration. Existing players should link new methods in Account settings first.

## Game guarantees

- Live rounds use elapsed server time: 120 seconds to submit, then 60 seconds to vote by default. America/New_York is retained for date displays and streaks. Historical daily rounds keep their original deadlines.
- Likes are fictional, non-transferable currency, separate from voting points and Followers. A unique starting grant defaults to 100. No payment integration exists.
- Eligible submissions and valid ballots earn unique participation receipts. Rewards settle once at finalization. Edits and retries cannot duplicate awards.
- Purchases, inventory consumption, effects, participation and finalization retain their transactional database boundaries. Immutable ledger/results and no-overdraft protections remain enforced by SQLite/libSQL triggers and constraints.
- Each whitespace-separated token in a new or edited text response can have up to 20 characters, including dashes and underscores. Word Expansion increases the word count only.
- Supported power-up effects include word limit, positive-point multiplier, round-Likes multiplier and image responses. Each player has one activation slot per round.
- Ballots offer three ranked favorites. The downvote and PR Team power-up are retired. Rounds that finished before the change keep their original scoring.
- Signed-in players can post anonymous comments on response cards during voting and after finalization. Threads support any number of comments and load 20 at a time. Players can delete their own comments and staff can remove any comment.
- GIF Response lets a player upload a GIF, PNG, JPEG or WebP up to 2 MB as their entry. The first successful upload consumes one item. Replacements are free until submissions close. The server re-encodes images without metadata and serves them on the same origin, first to the author, then to eligible signed-in viewers during voting, and publicly once results are finalized.
- Round rules and activated effects are immutable snapshots. New balance edits do not rewrite finalized scores or completed transactions.
- Every supported power-up can activate on the current prompt before a response exists, until submissions close. Activation reserves the round's power-up slot and consumes one owned item transactionally. Saving a response later links the snapshotted effect to that response.
- The Owner can end voting early from Administrator Access. The server records the closure, immediately enforces the earlier cutoff, and completes the same idempotent scoring and reward settlement used for scheduled results.
- Voting cards expose response content, anonymous comments and reactions. Author identities, scores and power-up activation details become available with finalized results.
- Daily activity counts once per Eastern date for a valid submission or ballot. Freezes preserve the streak without adding activity days or rewards. Missing a day never deducts Likes, Followers or earned cosmetics.
- Frozen and missed-day decisions use the versioned settings effective on each day. The default weekly refill is one freeze each Monday, capped at one banked freeze.

Staff configure live durations in Creator studio → Live game. Started rounds retain their deadlines. Legacy calendar scheduling remains supported by the backend for compatibility.

The production GitHub Actions workflow invokes the server to finalize due rounds using short-lived GitHub OIDC tokens. The job checks every five minutes and can wait for a nearby cutoff. Guest and signed-in results requests also finalize overdue rounds. The database enforces the cutoff, and publication exposes scores and identities only after finalization commits. GitHub scheduled workflows can be delayed or disabled after public repository inactivity. If needed, re-enable **Finalize daily rounds** in the repository's Actions tab.

## Source map

- `app/ui.tsx`, `app/social-ui.tsx`: responsive game, profile and admin interfaces.
- `app/api/game/route.ts`: authenticated same-origin operations and rate limits.
- `auth.ts`, `lib/current-user.ts`, `lib/identity-policy.ts`: verified OAuth sessions, allowlist and owner policy.
- `lib/database.ts`: hosted libSQL adapter with atomic write batches.
- `lib/server.ts`, `lib/rules.ts`: currency, competition and settlement.
- `lib/social.ts`, `lib/progression.ts`, `lib/time.ts`: cosmetics, tiers, streaks and named-zone date rules.
- `lib/live-game.ts`, `app/live-game-ui.tsx`: live sessions, queues, host controls and standings.
- `lib/response-style.ts`, `app/response-style-ui.tsx`: validated response borders, presets and avatars.
- `db/schema.ts`, `drizzle/`: normalized schema and immutable migrations.
- `scripts/`: environment checks, migration runner, safe restore and verified legacy-account linking.
- `tests/`: SQLite/libSQL, concurrency, privacy and rendering checks.

Use Git branches and reviewed pull requests for collaboration. Read [COLLABORATING.md](COLLABORATING.md). The original Sites deployment and its source are separate from this Vercel edition.
