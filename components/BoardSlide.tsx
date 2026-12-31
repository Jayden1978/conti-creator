'use client';

// 정규 B유형: ClassIn 칠판 한 화면을 좌우 두 칸으로 나눈 장.
// 왼쪽은 머리칸 아래에서, 오른쪽은 맨 위에서 같은 내용이 시작된다.
import { useLayoutEffect, useRef, useState } from 'react';
import type { SlideItem } from '@/lib/types';
import { splitOrdering, boardTypeLabel, markedPhraseAfter } from '@/lib/board';

export const BOARD_W = 980;
export const BOARD_H = 526;
const LINE = 6;
const MID = 487;
const HEAD = 96;
const LEFT_TOP = HEAD + LINE + 10;
const RIGHT_TOP = LINE + 10;
const CELL_W = 449;
const CELL_H = BOARD_H - LEFT_TOP - LINE - 7;
const KO = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const EN = `Arial, Helvetica, ${KO}`;

// 큰 글자·넓은 줄 간격부터 차례로 넣어 보고 처음으로 들어가는 크기를 쓴다
const FIT_STEPS: [number, number][] = [];
for (let f = 13; f >= 8; f -= 0.5) for (const lh of [1.72, 1.55, 1.42, 1.32]) FIT_STEPS.push([f, lh]);
FIT_STEPS.sort((a, b) => b[0] * 2 + b[1] * 6 - (a[0] * 2 + a[1] * 6));

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v));

type Range = { start: number; end: number; kind: 'underline' | 'circle' | 'blank' | 'box' };

function MarkedText({ text, underline, underlineCircles, boxes = [] }: {
  text: string; underline?: string; underlineCircles?: boolean; boxes?: string[];
}) {
  const ranges: Range[] = [];
  const add = (start: number, end: number, kind: Range['kind']) => {
    if (start < 0 || ranges.some((r) => start < r.end && end > r.start)) return;
    ranges.push({ start, end, kind });
  };
  for (const m of text.matchAll(/_{2,}/g)) add(m.index!, m.index! + m[0].length, 'blank');
  if (underlineCircles) {
    for (const m of text.matchAll(/[①②③④⑤]/g)) add(m.index!, m.index! + 1 + markedPhraseAfter(text, m.index!).length, 'circle');
  }
  if (underline) { const i = text.indexOf(underline); add(i, i + underline.length, 'underline'); }
  for (const b of boxes) { const i = b ? text.indexOf(b) : -1; add(i, i + b.length, 'box'); }
  ranges.sort((a, b) => a.start - b.start);

  const ul: React.CSSProperties = { textDecoration: 'underline' };
  const out: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach((r, i) => {
    if (r.start < pos) return;
    if (r.start > pos) out.push(text.slice(pos, r.start));
    const body = text.slice(r.start, r.end);
    // 바로 붙은 문장부호는 줄이 갈라지지 않게 같은 덩어리에 넣는다
    const tail = r.kind === 'underline' ? '' : text.slice(r.end).match(/^[^\s_①-⑤]*/)![0];
    if (r.kind === 'underline') out.push(<span key={i} style={ul}>{body}</span>);
    else if (r.kind === 'circle') {
      out.push(<span key={i} style={{ whiteSpace: 'nowrap' }}>{body[0]}<span style={ul}>{body.slice(1).trimStart()}</span>{tail}</span>);
    } else if (r.kind === 'blank') {
      out.push(
        <span key={i} style={{ whiteSpace: 'nowrap' }}>
          <span style={{ display: 'inline-block', width: `${Math.min(7, Math.max(2.4, body.length * 0.55))}em`, height: '0.95em', borderBottom: '1px solid #fff', margin: '0 2px', verticalAlign: 'baseline' }} />
          {tail}
        </span>
      );
    } else {
      out.push(
        <span key={i} style={{ whiteSpace: 'nowrap' }}>
          <span style={{ display: 'inline-block', lineHeight: 1.15, border: '1px solid #F5A623', padding: '0 2px' }}>{body}</span>{tail}
        </span>
      );
    }
    pos = r.end + tail.length;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return <>{out}</>;
}

const passageStyle: React.CSSProperties = {
  fontFamily: EN, fontWeight: 700, fontSize: 'var(--fs)', lineHeight: 'var(--lh)', textAlign: 'justify', wordBreak: 'break-word',
};

function OrderingSections({ sections, boxes }: { sections: { label: string; text: string }[]; boxes?: string[] }) {
  return (
    <>
      {sections.map((sec) => (
        <div key={sec.label} style={{ ...passageStyle, marginBottom: 7 }}>
          <span style={{ color: '#F5B53D' }}>({sec.label})</span>&nbsp; <MarkedText text={sec.text} boxes={boxes} />
        </div>
      ))}
    </>
  );
}

function Footnotes({ notes: raw }: { notes: string[] }) {
  // 한 줄에 "* a: … ** b: …"로 붙어 온 각주는 낱낱이 나눈다
  const notes = raw.flatMap((n) => n.split(/\s*\*+\s*/)).filter(Boolean);
  if (!notes.length) return null;
  return (
    <div style={{ fontFamily: KO, fontStyle: 'italic', fontSize: 10, lineHeight: 1.4, color: '#a9abb2', textAlign: 'right', margin: '3px 0 7px' }}>
      {notes.map((n, i) => <span key={i} style={{ display: 'inline-block', marginLeft: 12 }}>{'*'.repeat(i + 1)} {n}</span>)}
    </div>
  );
}

function PassageContent({ data }: { data: SlideItem['data'] }) {
  const p = data.passage;
  const type = s(p?.questionType);
  const isOrdering = /순서|order/i.test(type);
  const isInsert = /삽입/.test(type);
  const isInline = /어법성|어법 판단|어법상|어휘 적절성|어휘적절|낱말/.test(type);
  let text = s(p?.text);
  if (isInline) text = text.replace(/\(([1-5])\)/g, (_, d) => '①②③④⑤'[Number(d) - 1]).replace(/_{2,}/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  const underlined = s(p?.underlinedText).replace(/\s+/g, ' ');
  const given = isInsert ? underlined : '';
  if (given && text.startsWith(given)) text = text.slice(given.length).trim();
  const ordering = isOrdering ? splitOrdering(text) : null;
  const box = given || ordering?.intro || '';
  // 요약문: 화살표 아래의 요약 문장은 따로 상자에 넣는다
  const [body, summary] = /요약/.test(type) ? text.split(/\s*[↓⇩⬇➡→]\s*/) : [text];
  const stem = s(p?.stem) || s(data.title);
  const choices = (Array.isArray(data.choices) ? data.choices : [])
    .map((c) => s(c).replace(/^[①②③④⑤]\s*/, ''))
    .map((c) => {
      if (!c.startsWith('{')) return c;
      try { return Object.entries(JSON.parse(c)).map(([k, v]) => `(${k}) ${Array.isArray(v) ? v.join(' / ') : v}`).join('  '); } catch { return c; }
    });
  const showChoices = !isInline && choices.some((c) => c);
  const choiceStyle: React.CSSProperties = { fontFamily: EN, fontWeight: 700, fontSize: 'min(var(--fs), 12.5px)', lineHeight: 1.45 };

  return (
    <>
      <div style={{ fontFamily: KO, fontWeight: 700, fontSize: 17, lineHeight: 1.35, marginBottom: 7 }}>
        {p?.questionNumber ? `${p.questionNumber}. ` : ''}{stem}
      </div>
      {box && (
        <div style={{ background: '#0b0b0c', border: '1px solid #55575e', borderRadius: 3, padding: '6px 7px', marginBottom: 9 }}>
          <div style={passageStyle}>{box}</div>
        </div>
      )}
      {ordering
        ? <OrderingSections sections={ordering.sections} />
        : <div style={passageStyle}><MarkedText text={body} underlineCircles={isInline} underline={isInsert || isInline ? '' : underlined} /></div>}
      {summary && (
        <div style={{ border: '1px solid #8a8d95', borderRadius: 3, padding: '6px 7px', margin: '8px 0 4px' }}>
          <div style={passageStyle}><MarkedText text={summary.replace(/\(([AB])\)(?!\s*_)/g, '($1)____')} /></div>
        </div>
      )}
      <Footnotes notes={(p?.footnotes ?? []).map(s).filter(Boolean)} />
      {showChoices && (ordering ? (
        <div style={{ ...choiceStyle, display: 'flex', justifyContent: 'space-between' }}>
          {choices.map((c, i) => <span key={i} style={{ whiteSpace: 'nowrap' }}>{'①②③④⑤'[i]} {c}</span>)}
        </div>
      ) : (
        <div style={{ marginTop: 5 }}>
          {choices.map((c, i) => (
            <div key={i} style={{ ...choiceStyle, display: 'flex', gap: 4 }}><span>{'①②③④⑤'[i]}</span><span>{c}</span></div>
          ))}
        </div>
      ))}
    </>
  );
}

function QuestionsContent({ data }: { data: SlideItem['data'] }) {
  const qs = Array.isArray(data.interactiveQuestions) ? data.interactiveQuestions : [];
  const connectors = data.connectors ?? [];
  const ordering = connectors.length ? splitOrdering(s(data.passage?.text).replace(/\s+/g, ' ')) : null;
  return (
    <div style={{ minHeight: CELL_H, display: 'flex', flexDirection: 'column' }}>
      {qs.map((q, i) => (
        <div key={i} style={{ flex: '1 0 auto', minHeight: ordering ? 78 : 90, height: ordering ? 78 : CELL_H / Math.max(3, qs.length), fontFamily: KO, fontSize: 12.5, lineHeight: 1.3, marginLeft: -7 }}>
          <MarkedText text={`${i + 1}. ${s(q.question).replace(/^\d+\s*[.)]\s*/, '')}`} />
        </div>
      ))}
      {ordering && (
        <div>
          <OrderingSections sections={ordering.sections} boxes={connectors} />
          <Footnotes notes={(data.passage?.footnotes ?? []).map(s).filter(Boolean)} />
        </div>
      )}
    </div>
  );
}

export default function BoardSlide({ slide, scale = 1 }: { slide: SlideItem; scale?: number }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const [extraH, setExtraH] = useState(0);
  const { data, type } = slide;
  const isPassage = type === 'board-passage';

  useLayoutEffect(() => {
    let alive = true;
    const fit = () => {
      const root = rootRef.current, cell = leftRef.current;
      if (!alive || !root || !cell) return;
      let over = 0;
      for (const [f, lh] of FIT_STEPS) {
        root.style.setProperty('--fs', `${f}px`);
        root.style.setProperty('--lh', String(lh));
        over = cell.scrollHeight - CELL_H;
        if (over <= 0) break;
      }
      // 가장 작은 글자로도 넘치면 자르지 않고 칠판을 아래로 늘린다
      setExtraH(Math.max(0, over));
    };
    fit();
    document.fonts?.ready.then(fit);
    return () => { alive = false; };
  }, [data, type]);

  const H = BOARD_H + extraH;
  const bar = (left: number, top: number, width: number, height: number) => (
    <div key={`${left}-${top}-${width}`} style={{ position: 'absolute', left, top, width, height, background: '#fff' }} />
  );
  const label = [data.passage?.questionNumber ? `${data.passage.questionNumber}번` : '', boardTypeLabel(s(data.passage?.questionType))].filter(Boolean).join(' ');
  const content = isPassage ? <PassageContent data={data} /> : <QuestionsContent data={data} />;

  return (
    <div ref={rootRef} style={{
      width: BOARD_W, height: H, position: 'relative', overflow: 'hidden', flexShrink: 0, color: '#fff', background: 'transparent',
      transform: `scale(${scale})`, transformOrigin: 'top left', textAlign: 'left',
    }}>
      {bar(0, 0, BOARD_W, LINE)}
      {bar(0, H - LINE, BOARD_W, LINE)}
      {bar(0, 0, LINE, H)}
      {bar(MID, 0, LINE, H)}
      {bar(BOARD_W - LINE, 0, LINE, H)}
      {bar(0, HEAD, MID + LINE, LINE)}
      {(isPassage ? [345] : [61, 204, 346]).map((x) => bar(x, 0, LINE, HEAD))}
      {isPassage && (
        <div style={{ position: 'absolute', left: LINE, top: LINE, width: 345 - LINE, height: HEAD - LINE, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: KO, fontSize: label.length > 10 ? 28 : 36, lineHeight: 1.2, color: '#ff1600', whiteSpace: 'nowrap' }}>
          {label}
        </div>
      )}
      <div style={{ position: 'absolute', left: LINE + 18, top: LEFT_TOP, width: CELL_W }}><div ref={leftRef}>{content}</div></div>
      <div style={{ position: 'absolute', left: MID + LINE + 17, top: RIGHT_TOP, width: CELL_W }}>{content}</div>
    </div>
  );
}
