"use client";
/* eslint-disable @next/next/no-img-element */
import { useState, type CSSProperties, type ReactNode } from "react";
import { ART_FRAMES, BORDER_DEFAULT, BORDER_PRESETS, safeResponseBorder, type ResponseBorder } from "../lib/response-style";

export function ResponseBox({ border, children, compact = false }: { border?: unknown; children: ReactNode; compact?: boolean }) {
  const b = safeResponseBorder(border);
  const style: CSSProperties = b.frame ? {
    borderImageSource: `url("/response-frames/${b.frame}.webp")`,
  } : {
    border: `${b.width}px ${b.style} ${b.color}`, borderRadius: b.radius,
    boxShadow: b.glow ? `0 0 16px ${b.color}55` : undefined,
  };
  return <div className={`response-box${b.frame ? ` illustrated-response frame-${b.frame}` : ""}${compact ? " frame-thumbnail" : ""}`} style={style}>
    <div className="response-box-content">{children}</div>
  </div>;
}
export function PlayerAvatar({ name, image }: { name: string; image?: string }) {
  const [failed, setFailed] = useState(false);
  return <span className="leaderboard-avatar">
    {image && !failed ? <img src={image} alt={`${name}’s profile picture`} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : <span aria-label={`${name}’s profile picture`}>{Array.from(name || "?")[0].toUpperCase()}</span>}
  </span>;
}
export function ResponseBorderEditor({ value, change }: { value: unknown; change: (value: ResponseBorder) => void }) {
  const b = safeResponseBorder(value);
  return <fieldset className="response-border-editor">
    <legend>Response box</legend>
    <p className="help">Your text or image appears inside this border. Save your profile, then submit or update a response to use it. Only the box styling is visible during anonymous voting.</p>
    <div className="illustrated-frame-grid" role="group" aria-label="Illustrated response frames">
      {ART_FRAMES.map((frame) => <button type="button" className={`illustrated-frame-option${b.frame === frame.id ? " selected" : ""}`} key={frame.id}
        aria-pressed={b.frame === frame.id} onClick={() => change({ ...BORDER_DEFAULT, color: frame.color, frame: frame.id })}>
        <ResponseBox border={{ ...BORDER_DEFAULT, frame: frame.id }} compact><span>Your response</span></ResponseBox>
        <span className="frame-option-title">{frame.name}<span className="frame-selected">{b.frame === frame.id ? "Selected" : "Select"}</span></span>
        <span className="frame-option-description">{frame.description}</span>
      </button>)}
    </div>
    <p className="help">Want a simpler look? Choose a classic style below.</p>
    <div className="border-presets" role="group" aria-label="Response border presets">
      {BORDER_PRESETS.map(({ name, ...preset }) => <button className="secondary" type="button" key={name} onClick={() => change(preset)}>{name}</button>)}
    </div>
    {!b.frame && <><div className="form-grid">
      <label className="form-label">Border color<input type="color" value={b.color} onChange={(e) => change({ ...b, color: e.target.value })} /></label>
      <label className="form-label">Line style<select value={b.style} onChange={(e) => change({ ...b, style: e.target.value })}>
        {["solid", "double", "dashed", "dotted"].map((style) => <option key={style}>{style}</option>)}
      </select></label>
      <label className="form-label">Thickness · {b.width}px<input type="range" min="1" max="8" value={b.width} onChange={(e) => change({ ...b, width: Number(e.target.value) })} /></label>
      <label className="form-label">Corners · {b.radius}px<input type="range" min="0" max="32" value={b.radius} onChange={(e) => change({ ...b, radius: Number(e.target.value) })} /></label>
    </div>
    <label className="checkbox"><input type="checkbox" checked={b.glow} onChange={(e) => change({ ...b, glow: e.target.checked })} /> Soft glow</label></>}
    <p className="frame-preview-label">LIVE PREVIEW{b.frame ? ` · ${ART_FRAMES.find((frame) => frame.id === b.frame)?.name}` : ""}</p>
    <ResponseBox border={b}><h3>Your next great response goes here.</h3></ResponseBox>
  </fieldset>;
}
