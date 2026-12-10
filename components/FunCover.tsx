import BgRemovedImage from './BgRemovedImage';

// 표지는 PNG 한 장으로 올라가므로 움직임 없이 "멈춘 화면"만으로 재미있게 꾸민다.
// html2canvas가 그대로 찍을 수 있게 div·글자만 쓴다(SVG·CSS 애니메이션·이모지 없음).

const DOODLES = [
  { ch: 'A', x: 470, y: 64, size: 40, color: '#F97316', rot: -14 },
  { ch: 'B', x: 640, y: 34, size: 28, color: '#38BDF8', rot: 10 },
  { ch: 'C', x: 1000, y: 520, size: 34, color: '#4ADE80', rot: -8 },
  { ch: '?', x: 36, y: 462, size: 44, color: '#F472B6', rot: 12 },
  { ch: '!', x: 690, y: 520, size: 38, color: '#FBBF24', rot: 14 },
  { ch: 'abc', x: 880, y: 44, size: 24, color: '#A78BFA', rot: -6 },
  { ch: '★', x: 118, y: 52, size: 22, color: '#F97316', rot: 0 },
  { ch: '★', x: 560, y: 488, size: 28, color: '#FBBF24', rot: 15 },
  { ch: '✦', x: 735, y: 160, size: 26, color: '#FDE047', rot: 0 },
  { ch: '✦', x: 1030, y: 250, size: 20, color: '#FDE047', rot: 20 },
];

const CONFETTI = [
  { x: 520, y: 150, w: 14, h: 6, c: '#F97316', r: 30 }, { x: 600, y: 420, w: 12, h: 5, c: '#38BDF8', r: -25 },
  { x: 430, y: 520, w: 10, h: 10, c: '#FBBF24', r: 45 }, { x: 170, y: 540, w: 14, h: 6, c: '#A78BFA', r: 60 },
  { x: 960, y: 140, w: 12, h: 5, c: '#4ADE80', r: -40 }, { x: 330, y: 40, w: 10, h: 10, c: '#F472B6', r: 20 },
  { x: 800, y: 560, w: 14, h: 6, c: '#F97316', r: -15 }, { x: 250, y: 470, w: 6, h: 6, c: '#FDE047', r: 0 },
];

const DOTS = [
  { x: 520, y: 330, r: 9, c: 'rgba(249,115,22,0.35)' }, { x: 590, y: 250, r: 5, c: 'rgba(251,191,36,0.45)' },
  { x: 185, y: 420, r: 7, c: 'rgba(56,189,248,0.4)' }, { x: 985, y: 430, r: 11, c: 'rgba(244,114,182,0.35)' },
  { x: 760, y: 470, r: 6, c: 'rgba(167,139,250,0.45)' },
];

export default function FunCover({
  title, subtitle, subtitleSize, subtitleColor, titleSize, titleColor, content, items, baseStyle,
}: {
  title: string; subtitle: string; subtitleSize?: number; subtitleColor?: string; titleSize?: number; titleColor?: string;
  content?: string; items?: string[]; baseStyle: React.CSSProperties;
}) {
  return (
    <div style={{ ...baseStyle, background: 'transparent' }}>
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 6, background: 'linear-gradient(90deg, #F97316, #FBBF24, #F472B6, #38BDF8)' }} />
      <div style={{ position: 'absolute', top: -100, right: -100, width: 400, height: 400, borderRadius: '50%', background: 'rgba(249,115,22,0.08)' }} />
      <div style={{ position: 'absolute', bottom: -80, left: -80, width: 300, height: 300, borderRadius: '50%', background: 'rgba(56,189,248,0.06)' }} />

      {CONFETTI.map((c, i) => (
        <div key={`c${i}`} style={{ position: 'absolute', left: c.x, top: c.y, width: c.w, height: c.h, background: c.c, borderRadius: 2, transform: `rotate(${c.r}deg)`, opacity: 0.8 }} />
      ))}
      {DOTS.map((d, i) => (
        <div key={`d${i}`} style={{ position: 'absolute', left: d.x, top: d.y, width: d.r * 2, height: d.r * 2, borderRadius: '50%', background: d.c }} />
      ))}
      {DOODLES.map((f, i) => (
        <div key={`f${i}`} style={{
          position: 'absolute', left: f.x, top: f.y, fontSize: f.size, fontWeight: 900, color: f.color, opacity: 0.9, lineHeight: 1,
          transform: `rotate(${f.rot}deg)`, fontFamily: '"Arial Rounded MT Bold", "Noto Sans KR", sans-serif',
        }}>{f.ch}</div>
      ))}

      {/* 캐릭터 + 말풍선 */}
      <div style={{ position: 'absolute', right: 40, top: 150, width: 320 }}>
        <BgRemovedImage src="/cover-photo.png" tolerance={40} style={{ width: '100%', height: 'auto', display: 'block' }} />
      </div>
      <div style={{ position: 'absolute', right: 250, top: 92, transform: 'rotate(-3deg)' }}>
        <div style={{
          position: 'relative', background: '#fff', color: '#1a1a1a', fontSize: 16, fontWeight: 800,
          padding: '10px 16px', borderRadius: 16, whiteSpace: 'nowrap', boxShadow: '0 4px 0 rgba(249,115,22,0.9)',
        }}>
          오늘도 같이 정복해 보자!
          <div style={{ position: 'absolute', right: 26, bottom: -7, width: 14, height: 14, background: '#fff', transform: 'rotate(45deg)' }} />
        </div>
      </div>
      <div style={{
        position: 'absolute', right: 52, bottom: 70, transform: 'rotate(8deg)',
        background: '#38BDF8', color: '#0b1220', fontSize: 14, fontWeight: 900, letterSpacing: 1.5,
        padding: '6px 14px', borderRadius: 8, boxShadow: '0 3px 0 rgba(0,0,0,0.35)',
      }}>LEVEL UP ↑</div>

      <div style={{ position: 'absolute', left: 60, top: 220, width: 5, height: 160, background: 'linear-gradient(180deg, #F97316, #FBBF24)', borderRadius: 3 }} />

      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '60px 440px 60px 90px' }}>
        <div style={{ marginBottom: 12 }}>
          <span style={{
            display: 'inline-block', fontSize: 12, fontWeight: 900, letterSpacing: 2, color: '#F97316',
            border: '2px dashed rgba(249,115,22,0.7)', borderRadius: 6, padding: '3px 10px', transform: 'rotate(-2deg)',
          }}>TODAY&apos;S MISSION</span>
        </div>
        <p style={{ fontSize: subtitleSize || 26, color: subtitleColor || '#FBBF24', fontWeight: 700, letterSpacing: 1, marginBottom: 12 }}>
          {subtitle || 'English Class'}
        </p>
        <h1 style={{ fontSize: titleSize || 44, fontWeight: 900, color: titleColor || '#fff', lineHeight: 1.25, marginBottom: 14 }}>
          {title}
        </h1>
        {/* 손으로 그은 듯한 형광펜 밑줄 */}
        <div style={{ width: 240, height: 8, background: 'rgba(249,115,22,0.75)', borderRadius: 6, transform: 'rotate(-1.5deg)', marginBottom: 20 }} />
        <div style={{ marginBottom: 14 }}>
          <span style={{
            display: 'inline-block', fontSize: 15, fontWeight: 900, letterSpacing: 2, color: '#1a1a1a',
            background: 'linear-gradient(90deg, #F97316, #FBBF24)', padding: '7px 18px', borderRadius: 20,
            transform: 'rotate(-3deg)', boxShadow: '0 4px 0 rgba(0,0,0,0.35)',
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
