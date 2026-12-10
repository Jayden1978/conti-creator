'use client';

import { useEffect, useState } from 'react';
import BgRemovedImage from './BgRemovedImage';

// 표지 애니메이션: 모든 움직임을 t(0~1, 한 바퀴) 하나로 계산한다.
// 화면에서는 t가 계속 돌고, PNG/GIF 저장 때는 t를 직접 넘겨 한 장면씩 찍는다(CSS 애니메이션은 html2canvas가 못 찍음).
export const COVER_LOOP_MS = 3200;

const TAU = Math.PI * 2;
const wave = (t: number, phase = 0) => Math.sin(TAU * (t + phase));

const FLOATERS = [
  { ch: 'A', x: 470, y: 70, size: 34, color: '#F97316', ph: 0 },
  { ch: '★', x: 560, y: 500, size: 26, color: '#FBBF24', ph: 0.2 },
  { ch: 'B', x: 640, y: 40, size: 26, color: '#38BDF8', ph: 0.45 },
  { ch: '?', x: 40, y: 470, size: 38, color: '#F472B6', ph: 0.3 },
  { ch: 'C', x: 1010, y: 520, size: 30, color: '#4ADE80', ph: 0.65 },
  { ch: '!', x: 690, y: 530, size: 34, color: '#FBBF24', ph: 0.8 },
  { ch: '★', x: 120, y: 60, size: 20, color: '#F97316', ph: 0.55 },
  { ch: 'abc', x: 900, y: 60, size: 22, color: '#A78BFA', ph: 0.1 },
];

const BUBBLES = [
  { x: 520, r: 10, color: 'rgba(249,115,22,0.35)', ph: 0 },
  { x: 600, r: 6, color: 'rgba(251,191,36,0.4)', ph: 0.35 },
  { x: 180, r: 8, color: 'rgba(56,189,248,0.35)', ph: 0.6 },
  { x: 980, r: 12, color: 'rgba(244,114,182,0.3)', ph: 0.15 },
  { x: 330, r: 5, color: 'rgba(74,222,128,0.4)', ph: 0.8 },
  { x: 760, r: 7, color: 'rgba(167,139,250,0.4)', ph: 0.5 },
];

const SPARKS = [
  { x: 730, y: 150, ph: 0 },
  { x: 1020, y: 230, ph: 0.33 },
  { x: 790, y: 440, ph: 0.66 },
];

function useLoopT(fixed?: number) {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (fixed !== undefined) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      setT(((now - start) % COVER_LOOP_MS) / COVER_LOOP_MS);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fixed]);
  return fixed ?? t;
}

export default function AnimatedCover({
  title, subtitle, subtitleSize, subtitleColor, titleSize, titleColor, content, items, baseStyle, t: fixedT,
}: {
  title: string; subtitle: string; subtitleSize?: number; subtitleColor?: string; titleSize?: number; titleColor?: string;
  content?: string; items?: string[]; baseStyle: React.CSSProperties; t?: number;
}) {
  const t = useLoopT(fixedT);
  const W = 1080, H = 600;
  const chars = Array.from(title);

  return (
    <div style={{ ...baseStyle, background: 'transparent' }}>
      {/* 상단 바 + 지나가는 반짝임 */}
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 6, background: 'linear-gradient(90deg, #F97316, #FBBF24, #F97316)', overflow: 'hidden' }}>
        <div style={{ position: 'absolute', top: 0, left: -160 + t * (W + 320), width: 160, height: 6, background: 'linear-gradient(90deg, rgba(255,255,255,0), rgba(255,255,255,0.9), rgba(255,255,255,0))' }} />
      </div>

      {/* 천천히 숨 쉬는 배경 원 */}
      <div style={{ position: 'absolute', top: -100, right: -100, width: 400, height: 400, borderRadius: '50%', background: 'rgba(249,115,22,0.08)', transform: `scale(${1 + 0.06 * wave(t)})` }} />
      <div style={{ position: 'absolute', bottom: -80, left: -80, width: 300, height: 300, borderRadius: '50%', background: 'rgba(56,189,248,0.06)', transform: `scale(${1 + 0.08 * wave(t, 0.5)})` }} />

      {/* 위로 떠오르는 방울 */}
      {BUBBLES.map((b, i) => {
        const p = (t + b.ph) % 1;
        return (
          <div key={`b${i}`} style={{
            position: 'absolute', left: b.x + 14 * wave(p * 2, b.ph), top: H + 20 - p * (H + 60),
            width: b.r * 2, height: b.r * 2, borderRadius: '50%', background: b.color,
            opacity: p < 0.1 ? p * 10 : p > 0.85 ? (1 - p) / 0.15 : 1,
          }} />
        );
      })}

      {/* 둥실둥실 글자·별 */}
      {FLOATERS.map((f, i) => (
        <div key={`f${i}`} style={{
          position: 'absolute', left: f.x, top: f.y + 10 * wave(t, f.ph),
          fontSize: f.size, fontWeight: 900, color: f.color, opacity: 0.85, lineHeight: 1,
          transform: `rotate(${12 * wave(t, f.ph + 0.25)}deg)`,
          fontFamily: '"Arial Rounded MT Bold", "Noto Sans KR", sans-serif',
        }}>{f.ch}</div>
      ))}

      {/* 왼쪽 강조선 */}
      <div style={{ position: 'absolute', left: 60, top: 220 - 10 * wave(t), width: 5, height: 160 + 20 * wave(t), background: 'linear-gradient(180deg, #F97316, #FBBF24)', borderRadius: 3 }} />

      {/* 사진: 살짝 떠다니기 + 반짝이 */}
      <div style={{ position: 'absolute', right: 40, top: 140 + 8 * wave(t, 0.1), width: 320, transform: `rotate(${1.5 * wave(t, 0.35)}deg)` }}>
        <BgRemovedImage src="/cover-photo.png" tolerance={40} style={{ width: '100%', height: 'auto', display: 'block' }} />
      </div>
      {SPARKS.map((s, i) => {
        const k = Math.max(0, wave(t, s.ph));
        return (
          <div key={`s${i}`} style={{
            position: 'absolute', left: s.x, top: s.y, fontSize: 26, color: '#FDE047', lineHeight: 1,
            transform: `scale(${0.4 + 0.8 * k}) rotate(${45 * k}deg)`, opacity: 0.25 + 0.75 * k,
          }}>✦</div>
        );
      })}

      {/* 글자 */}
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '60px 440px 60px 90px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <p style={{ fontSize: subtitleSize || 28, color: subtitleColor || '#FBBF24', fontWeight: 700, letterSpacing: 2 }}>
            {subtitle || 'English Class'}
          </p>
        </div>
        <h1 style={{ fontSize: titleSize || 44, fontWeight: 900, color: titleColor || '#fff', lineHeight: 1.25, marginBottom: 18 }}>
          {chars.map((c, i) => (
            <span key={i} style={{
              display: 'inline-block', whiteSpace: 'pre',
              transform: `translateY(${-6 * Math.max(0, wave(t, -i / Math.max(chars.length, 1)))}px)`,
              color: Math.max(0, wave(t, -i / Math.max(chars.length, 1))) > 0.92 ? '#FDBA74' : undefined,
            }}>{c}</span>
          ))}
        </h1>
        <div style={{ marginBottom: 14 }}>
          <span style={{
            display: 'inline-block', fontSize: 15, fontWeight: 800, letterSpacing: 2, color: '#1a1a1a',
            background: 'linear-gradient(90deg, #F97316, #FBBF24)', padding: '6px 16px', borderRadius: 20,
            transform: `scale(${1 + 0.07 * Math.max(0, wave(t * 2))})`, transformOrigin: 'left center',
          }}>LET&apos;S START!</span>
        </div>
        {content && <p style={{ fontSize: 15, color: '#bbb', lineHeight: 1.7, marginBottom: items?.length ? 12 : 0 }}>{content}</p>}
        {items && items.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {items.map((item, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 5, height: 5, borderRadius: '50%', background: '#F97316', flexShrink: 0 }} />
                <span style={{ fontSize: 14, color: '#bbb', lineHeight: 1.5 }}>{item}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 4, background: 'linear-gradient(90deg, #F97316, transparent)' }} />
    </div>
  );
}
