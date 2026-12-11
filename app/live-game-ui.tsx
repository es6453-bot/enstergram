"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import Link from "next/link";
import { PlayerAvatar } from "./response-style-ui";
import { PlacementHonors, RewardSettings } from "./powerup-ui";

export function Leaderboard({ entries, title }: { entries: any[]; title: string }) {
  return <section className="panel game-leaderboard" aria-label={title}>
    <h2>{title}</h2>
    {!entries.length ? <p className="muted">Scores appear here when voting finishes.</p> :
      <div className="leaderboard-scroll"><table>
        <thead><tr><th scope="col">Place</th><th scope="col">Player</th><th scope="col">Points</th></tr></thead>
        <tbody>{entries.map((entry, i) => <tr key={i}>
          <td><strong>#{entry.rank}</strong></td>
          <td><div className="leaderboard-player"><PlayerAvatar name={entry.profile?.name || entry.name} image={entry.profile?.appearance?.avatar} />
            <span>{entry.profile?.name || entry.name} <PlacementHonors honors={entry.profile?.honors} />{entry.played !== undefined && <small>{entry.played} prompts · {entry.wins} wins</small>}</span></div></td>
          <td><strong>{entry.score}</strong></td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}
export function GameLobby({ game, busy, act }: any) {
  const lobby = game?.lobby;
  if (!game?.session || game.session.status !== "live") return <section className="panel game-lobby">
    <h2>No lobby open.</h2><p className="muted">The host will create the next game. Its lobby will appear here automatically.</p>
    {game?.session && <Link className="secondary" href="/results">View results</Link>}
  </section>;
  if (!game.session.lobby_enabled) return <section className="panel game-lobby"><h2>Game already underway.</h2><Link className="secondary" href="/submit">Return to the game</Link></section>;
  const members = lobby?.members ?? [];
  const readyCount = members.filter((m: any) => m.ready).length;
  const command = (action: string, fields = {}, message = "Lobby updated.") => act({ action, sessionId: game.session.id, ...fields }, message);
  return <section className="panel game-lobby" aria-label="Game lobby">
    <div className="eyebrow">GAME LOBBY</div><h2>{game.session.name}</h2>
    <p className="muted">{lobby?.open ? "Join the game and mark yourself ready. The host starts when everyone who joined is ready."
      : lobby?.joined ? "The game has started. Your place is saved for the whole game." : "This game has started. Join the next lobby before its first prompt."}</p>
    <p className="lobby-summary" role="status">{members.length} joined · {readyCount} ready{lobby?.open && lobby.allReady ? " · Everyone is ready!" : ""}</p>
    {!members.length ? <p className="muted">Waiting for players to join…</p> : <ul className="lobby-roster">
      {members.map((m: any, index: number) => <li key={index}>
        <div className="leaderboard-player"><PlayerAvatar name={m.name} image={m.avatar} /><strong>{m.name}{m.own ? " (you)" : ""} <PlacementHonors honors={m.honors} /></strong></div>
        <span className={m.ready ? "pill lobby-ready" : "pill"}>{m.ready ? "Ready" : "Not ready"}</span>
      </li>)}
    </ul>}
    {lobby?.open && <div className="border-presets">
      {!lobby.joined ? <button className="primary" disabled={busy} onClick={() => command("joinLobby", {}, "You joined the game. Mark yourself ready when you’re set.")}>Join game</button> : <>
        <button className="primary" disabled={busy} onClick={() => command("setLobbyReady", { ready: !lobby.ready }, lobby.ready ? "You’re marked not ready." : "You’re ready. Waiting for the host.")}>{lobby.ready ? "Mark not ready" : "I’m ready"}</button>
        <button className="secondary" disabled={busy} onClick={() => command("leaveLobby", {}, "You left the lobby.")}>Leave lobby</button>
      </>}
    </div>}
    {lobby?.started && lobby.joined && <Link className="secondary" href="/submit">Return to the game</Link>}
    {lobby?.started && !lobby.joined && <Link className="secondary" href="/results">Browse completed results</Link>}
  </section>;
}
export function LiveHost({ data, busy, act }: any) {
  const game = data.liveGame;
  const [name, setName] = useState("Game night");
  const [content, setContent] = useState("");
  const [durations, setDurations] = useState(game.settings);
  const [queueKey, setQueueKey] = useState(() => crypto.randomUUID());
  const live = game.session?.status === "live";
  const waiting = game.queue.filter((q: any) => !q.round_id);
  const running = data.rounds.find((r: any) => r.session_id === game.session?.id && !r.cancelled && !r.finalized);
  const command = (action: string, fields = {}, message = "Game updated.") => act({ action, sessionId: game.session?.id, ...fields }, message);
  return <section className="live-host">
    <h2>{live ? game.session.name : "Host a game."}</h2>
    <p className="muted">Queue as many prompts as you like. Players respond, vote, and see results in one sitting. Start the next prompt when everyone is ready.</p>
    {!live ? <div className="panel editor-form">
      <label className="form-label">Game name<input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <button className="primary" disabled={busy || !name.trim()} onClick={() => act({ action: "createGame", name }, "New game ready. Add prompts to the queue.")}>Create game</button>
    </div> : <>
      {game.session.lobby_enabled === 1 && <GameLobby game={game} busy={busy} act={act} />}
      <div className="panel editor-form">
        <h3>{running ? `Round #${running.number} · ${running.phase.toLowerCase()}` : "Ready for the next prompt"}</h3>
        {running && <p>{running.prompt}</p>}
        <div className="border-presets">
          <button className="primary" disabled={busy || !!running || !waiting.length || (game.lobby?.open && !game.lobby.allReady)}
            onClick={() => command("startNextPrompt", { queueId: waiting[0].id }, "Prompt started. Players have time to respond.")}>
            {game.queue.some((q: any) => q.round_id) ? "Start next prompt" : "Start first prompt"}
          </button>
          <button className="secondary" disabled={busy || !!running} onClick={() => command("endGame", {}, "Game finished. The leaderboard is saved.")}>Finish game</button>
        </div>
        {game.lobby?.open && !game.lobby.allReady && <p className="help">At least one player must join, and every joined player must be ready, before the first prompt can start. Hosting does not require joining as a player.</p>}
        <p className="help">Players follow the live phases automatically on the Play, Vote, and Results pages. Results stay visible until you start the next prompt.</p>
      </div>
      <form className="panel editor-form" onSubmit={async (e) => {
        e.preventDefault();
        if (await command("queuePrompt", { content, key: queueKey }, "Prompt added to the queue.")) {
          setContent(""); setQueueKey(crypto.randomUUID());
        }
      }}>
        <label className="form-label">Add a prompt<textarea required maxLength={1000} value={content} onChange={(e) => { setContent(e.target.value); setQueueKey(crypto.randomUUID()); }} /></label>
        <button className="secondary" disabled={busy || !content.trim()}>Add to queue</button>
        <p className="help">You can also add saved prompts from the Prompts tab. No daily limit.</p>
      </form>
      <h3>Up next · {waiting.length} prompts</h3>
      {!waiting.length && <p className="muted">The queue is empty. Add your next prompt above.</p>}
      {waiting.map((q: any, index: number) => <div className="panel admin-row" key={q.id}>
        <b>{index + 1}</b><div><h3>{q.prompt}</h3></div>
        <div className="row-actions">
          <button className="secondary" disabled={busy || index === 0} aria-label="Move prompt up" onClick={() => command("moveQueuedPrompt", { queueId: q.id, direction: "up" })}>↑</button>
          <button className="secondary" disabled={busy || index === waiting.length - 1} aria-label="Move prompt down" onClick={() => command("moveQueuedPrompt", { queueId: q.id, direction: "down" })}>↓</button>
          <button className="secondary" disabled={busy} onClick={() => command("removeQueuedPrompt", { queueId: q.id }, "Prompt removed from the queue.")}>Remove</button>
        </div>
      </div>)}
    </>}
    <form className="panel editor-form" onSubmit={(e) => { e.preventDefault(); void act({ action: "liveSettings", ...durations }, "Durations saved for future prompts."); }}>
      <h3>Round timers</h3>
      <div className="form-grid">
        <label className="form-label">Response time (seconds)<input type="number" min="10" max="1800" required value={durations.submission_seconds} onChange={(e) => setDurations({ ...durations, submission_seconds: Number(e.target.value) })} /></label>
        <label className="form-label">Voting time (seconds)<input type="number" min="10" max="1800" required value={durations.voting_seconds} onChange={(e) => setDurations({ ...durations, voting_seconds: Number(e.target.value) })} /></label>
      </div>
      <p className="help">Default: 2 minutes to respond, 1 minute to vote. Changes apply when the next prompt starts.</p>
      <button className="secondary" disabled={busy}>Save timers</button>
    </form>
    <RewardSettings game={game} busy={busy} act={act} />
    {game.session && <Leaderboard entries={game.leaderboard} title="Game leaderboard" />}
  </section>;
}
