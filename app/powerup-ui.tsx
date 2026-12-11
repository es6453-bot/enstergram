"use client";
/* eslint-disable @typescript-eslint/no-explicit-any, @next/next/no-img-element */
import { useState, type ReactNode } from "react";
import Link from "next/link";

export function DropPopup({ drop, dismiss }: any) {
  const [pending,setPending]=useState(false);
  const [error,setError]=useState(false);
  return <aside className="achievement-popup" role="status" aria-label="Catch-up power-up received">
    <span className="achievement-icon" aria-hidden="true">⚡</span>
    <div className="achievement-message"><strong>Catch-up drop!</strong><p>{drop.quantity} × {drop.name}</p><Link href="/inventory">Open your power-ups</Link>{error&&<p>Could not dismiss. Try again.</p>}</div>
    <button disabled={pending} aria-label="Dismiss power-up notification" onClick={async()=>{setPending(true);try{await dismiss(drop.id);}catch{setError(true);}finally{setPending(false);}}} >×</button>
  </aside>;
}

export function PlacementHonors({ honors }: { honors?: any }) {
  if (!honors?.badge && !honors?.title) return null;
  return <span className="placement-honors">
    {honors.badge && <span className="placement-honor-badge" title={honors.badge.name} aria-label={honors.badge.name}>
      {honors.badge.image ? <img src={honors.badge.image} alt="" referrerPolicy="no-referrer" /> : <span aria-hidden="true">{honors.badge.icon}</span>}
    </span>}
    {honors.title && <span className="placement-title">{honors.title.icon} {honors.title.name}</span>}
  </span>;
}
export function PowerupBag({ data, current, activeEffect, activate, activity }: {
  data: any; current: any; activeEffect: any; activate: (item: any) => void; activity: ReactNode;
}) {
  const [history, setHistory] = useState(false);
  return <main className="game-main powerup-bag">
    <div className="eyebrow">YOUR COMEBACK KIT</div><h1>Your power-ups.</h1>
    <p className="muted">Free catch-up drops help players in the lower {data.liveGame.rewardRules.lowerPercent}% of game standings. Active responders can receive a drop when the host starts the next prompt. Players tied on points are treated equally.</p>
    <div className="info-bar">Use one power-up per prompt before submissions close. Unused inventory stays yours.</div>
    {activeEffect && <p className="pill">Active this prompt: {activeEffect.name}</p>}
    <div className="powerup-bag-grid">
      {data.inventory.map((item: any) => <article className="panel powerup-bag-card" key={item.id}>
        {item.image ? <img className="bag-item-image" src={item.image} alt="" /> : <div className="bag-item-symbol" aria-hidden="true">{item.effect === "word_limit" ? "Aa+" : item.effect === "positive_multiplier" ? "⚡" : item.effect === "media_response" ? "▧" : "✦"}</div>}
        <span className="pill">{item.quantity} owned</span><h2>{item.name}</h2><p className="muted">{item.description}</p>
        <button className="primary" disabled={!current || !!activeEffect || !item.enabled || item.effect === "downvote_shield"} onClick={() => activate(item)}>Activate for current prompt</button>
      </article>)}
    </div>
    {!data.inventory.length && <section className="panel"><h2>Your next comeback starts here.</h2><p>Catch-up drops begin after the first scored prompt. Keep responding, then check your bag when the next prompt opens.</p></section>}
    {!current && <p className="help">Activation opens when the host starts a prompt.</p>}
    <button className="secondary" onClick={() => setHistory(!history)} aria-expanded={history}>Likes activity</button>
    {history && activity}
  </main>;
}
export function RewardSettings({ game, busy, act }: any) {
  const [rules, setRules] = useState(game.rewardRules);
  return <form className="panel editor-form" onSubmit={(e) => {e.preventDefault(); void act({action:"rewardSettings",rules},"Catch-up drops and placement honors updated for future prompts.");}}>
    <h3>Comebacks and placement honors</h3>
    <label className="checkbox"><input type="checkbox" checked={rules.dropsEnabled} onChange={(e)=>setRules({...rules,dropsEnabled:e.target.checked})} /> Spawn free catch-up power-ups</label>
    <div className="form-grid">
      <label className="form-label">Lower part of leaderboard (%)<input type="number" min="1" max="100" required value={rules.lowerPercent} onChange={(e)=>setRules({...rules,lowerPercent:Number(e.target.value)})}/></label>
      <label className="form-label">Items per eligible player<input type="number" min="1" max="5" required value={rules.quantity} onChange={(e)=>setRules({...rules,quantity:Number(e.target.value)})}/></label>
    </div>
    <p className="help">Uses overall game points. Leaders and everyone tied for first receive no drop. Players must have submitted in the previous prompt. The enabled Power-ups catalog is the drop pool.</p>
    <label className="checkbox"><input type="checkbox" checked={rules.podiumEnabled} onChange={(e)=>setRules({...rules,podiumEnabled:e.target.checked})} /> Grant badges and titles for high placements</label>
    <label className="form-label">Minimum responses for placement honors<input type="number" min="2" max="100" required value={rules.podiumMinEntries} onChange={(e)=>setRules({...rules,podiumMinEntries:Number(e.target.value)})}/></label>
    <p className="help">Edit award names, images, icons, and placement requirements in Profiles → Cosmetics. Positive scores are required. Started prompts keep their rules.</p>
    <button className="secondary" disabled={busy}>Save reward rules</button>
  </form>;
}
