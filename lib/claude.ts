import Groq from 'groq-sdk';
import type { SlideItem, SlideData, MinutesItem } from './types';

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// 분석(ANALYSIS_PROMPT) 같은 대용량 단발성 프롬프트 전용 — agentic compound 모델은
// 분당 토큰(TPM) 한도가 70,000으로 넉넉하지만, 가끔 자체적으로 도구 호출을 시도하며
// 컨텍스트가 부풀어 "Request Entity Too Large(413)"를 반환하는 경우가 있어
// 결정적 출력이 중요한 구조화 JSON 생성에는 적합하지 않다.
// groq/compound·compound-mini는 2026-09-21에 Groq에서 종료됨(404 model_not_found).
const PRIMARY_MODEL = 'openai/gpt-oss-120b';
const FALLBACK_MODEL = 'qwen/qwen3.8-27b';
// 슬라이드별 구조화 JSON 생성(어휘/퀴즈/꼬리질문 등) 전용 — 도구 호출을 하지 않는 순수
// reasoning 모델이라 출력이 안정적이다. TPM 한도는 8,000으로 더 적지만 프롬프트가
// 작아서(장당 한 번 호출) 충분하다.
export const STRUCTURED_MODEL = 'openai/gpt-oss-120b';
export const STRUCTURED_FALLBACK_MODEL = 'qwen/qwen3.8-27b';
const VISION_MODEL = 'qwen/qwen3.8-27b';

/**
 * 이미지 파일들 + 프롬프트를 Groq 비전 모델(Qwen)에 보내고 텍스트 응답을 반환.
 * 이 모델의 무료(on_demand) 티어는 분당 8000 토큰(TPM) 제한이 있어 이미지를 한 번에 여러 장
 * 보내면 바로 초과되므로, 이미지를 한 장씩 순차 처리하고 결과를 이어붙인다.
 */
async function groqVision(
  imageFiles: { base64: string; mediaType: string }[],
  promptText: string,
  systemInstruction: string
): Promise<string> {
  const results: string[] = [];

  for (const file of imageFiles) {
    const content: Groq.Chat.ChatCompletionContentPart[] = [
      { type: 'image_url', image_url: { url: `data:${file.mediaType};base64,${file.base64}` } },
      { type: 'text', text: promptText },
    ];

    let pageResult = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await groq.chat.completions.create({
          model: VISION_MODEL,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content },
          ],
          max_tokens: 4000,
          ...reasoningExtra(VISION_MODEL),
        });
        const text = response.choices[0].message.content || '';
        if (text.trim()) { pageResult = text; break; }
        // 숨겨진 reasoning이 토큰 예산을 다 써서 빈 응답이 오는 경우가 있음 — 재시도
        if (attempt < 3) continue;
      } catch (e: any) {
        const status = e?.status ?? e?.error?.status;
        if (status === 429 && attempt < 3) {
          const msg = String(e?.error?.message || e?.message || '');
          const waitMatch = msg.match(/try again in (?:(\d+)m)?([\d.]+)s/i);
          const waitMs = waitMatch ? Math.min(65_000, Math.ceil((Number(waitMatch[1] ?? 0) * 60 + parseFloat(waitMatch[2])) * 1000) + 500) : (attempt + 1) * 8000;
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw e;
      }
    }
    results.push(pageResult);
  }

  return results.join('\n\n--- 다음 이미지 ---\n\n');
}

// groq/compound* 는 agentic(자체 도구 호출) 모델이라 reasoning_format을 지원하지 않음.
// gpt-oss/qwen 순수 reasoning 모델은 hidden reasoning에 쓰는 토큰이 max_tokens 예산을
// 먼저 소비해버려 정작 보이는 답변이 잘리거나 비어버리는 경우가 있어, reasoning_effort를
// 최소로 낮춰 답변에 예산을 더 배정한다 (모델별로 허용값이 달라 분기 필요: gpt-oss는
// low/medium/high, qwen은 none/default만 허용).
function reasoningExtra(model: string): Record<string, any> {
  if (model.startsWith('groq/compound')) return {};
  if (model.startsWith('openai/gpt-oss')) return { reasoning_format: 'hidden', reasoning_effort: 'low' };
  if (model.startsWith('qwen/')) return { reasoning_format: 'hidden', reasoning_effort: 'none' };
  return { reasoning_format: 'hidden' };
}

export async function groqChat(
  messages: any[],
  max_tokens = 4000,
  systemMsg?: string,
  extra?: Record<string, any>,
  models: string[] = [PRIMARY_MODEL, FALLBACK_MODEL]
): Promise<string> {
  const msgs = systemMsg
    ? [{ role: 'system', content: systemMsg }, ...messages]
    : messages;

  for (const model of models) {
    const modelExtra = { ...reasoningExtra(model), ...extra };
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await groq.chat.completions.create({ model, messages: msgs, max_tokens, ...modelExtra });
        return res.choices[0].message.content || '';
      } catch (e: any) {
        const status = e?.status ?? e?.error?.status;
        // 429: rate limit — retry-after 헤더 또는 오류 메시지에서 대기 시간 추출
        if (status === 429) {
          // 일일 한도(요청 수 또는 토큰 수, TPD/RPD)가 바닥난 경우는 몇 초 기다린다고
          // 회복되지 않으므로(리셋까지 수 분~수 시간) 재시도하지 말고 바로 다음 모델로.
          // "on tokens per day (TPD)"류 메시지는 "try again in 14m53s"처럼 분 단위가
          // 섞여 있어 초 단위 정규식이 잘못 파싱할 수 있어 메시지 자체로 먼저 걸러낸다.
          const remainingReq = e?.headers?.get?.('x-ratelimit-remaining-requests');
          const msg = String(e?.error?.message || e?.message || '');
          if (remainingReq === '0' || /per day|\bTPD\b|\bRPD\b/i.test(msg)) break;
          const waitMatch = msg.match(/try again in (?:(\d+)m)?([\d.]+)s/i);
          const waitMs = waitMatch ? Math.min(65_000, Math.ceil((Number(waitMatch[1] ?? 0) * 60 + parseFloat(waitMatch[2])) * 1000) + 500) : (attempt + 1) * 5000;
          await new Promise(r => setTimeout(r, waitMs));
          continue;
        }
        // 503: over capacity / 413: 요청이 너무 큼(agentic 모델의 자체 도구 호출로 인한 컨텍스트 팽창 등) — 다음 모델 시도
        const is503 = status === 503 || String(e).includes('over capacity');
        const is413 = status === 413;
        // 404: 모델 종료·미지원 — 다음 모델로
        const is404 = status === 404;
        if (is503 || is413 || is404) break;
        throw e;
      }
    }
  }
  throw new Error('Groq API 요청 한도 초과. 잠시 후 다시 시도해주세요.');
}

/** PDF base64 → 텍스트 추출 */
async function extractPdfText(base64: string): Promise<string> {
  // Node.js에서 없는 브라우저 API 폴리필
  const g = globalThis as any;
  if (!g.DOMMatrix) g.DOMMatrix = class { constructor() {} };
  if (!g.DOMPoint) g.DOMPoint = class { constructor() {} };
  if (!g.DOMRect) g.DOMRect = class { constructor() {} };
  if (!g.Path2D) g.Path2D = class { constructor() {} };
  if (!g.ImageData) g.ImageData = class { constructor() {} };

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pdfParse = require('pdf-parse');
  const buffer = Buffer.from(base64, 'base64');
  const data = await pdfParse(buffer);
  // 시험지 페이지 전체를 넣고 일부만 잘라 보이게 만든 PDF는 안 보이는 문제의 글자가 그대로 남아 있다.
  // (예: 어법 4지문 PDF에 30~32번 지문과 깨진 한글 발문이 숨어 있었다.) 잘린 글자가 많으면 보이는 글자만 쓴다.
  try {
    const visible = await extractVisiblePdfText(base64);
    if (visible && visible.dropped > visible.kept * 0.2 && visible.text.trim().length > 200) {
      return repairPdfText(visible.text);
    }
  } catch (e) {
    console.error('extractVisiblePdfText failed:', e);
  }
  return repairPdfText(data.text || '');
}

type Mat = number[];
const matMul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const matApply = (m: Mat, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function boxOf(m: Mat, x0: number, y0: number, x1: number, y1: number): Mat {
  const pts = [matApply(m, x0, y0), matApply(m, x1, y0), matApply(m, x0, y1), matApply(m, x1, y1)];
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
const boxAnd = (a: Mat | null, b: Mat): Mat => (!a ? b : [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
const inBox = (r: Mat | null, x: number, y: number) => !r || (x >= r[0] - 1 && x <= r[2] + 1 && y >= r[1] - 1 && y <= r[3] + 1);

/**
 * 화면에 실제로 보이는 글자만 뽑는다. 그리기 명령을 따라가며 잘라내기 영역(폼 BBox, clip 경로의 외곽 사각형)을
 * 추적하고, 글자 줄의 시작점이 그 영역 밖이면 버린다. dropped/kept는 버린 글자 수와 남긴 글자 수.
 */
async function extractVisiblePdfText(base64: string): Promise<{ text: string; kept: number; dropped: number }> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const g0 = globalThis as any;
  // @ts-ignore — 워커 파일에는 타입 선언이 없다
  if (!g0.pdfjsWorker) g0.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const OPS = pdfjsLib.OPS as Record<string, number>;
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(Buffer.from(base64, 'base64')) }).promise;
  const pages: string[] = [];
  let kept = 0, dropped = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const { fnArray, argsArray } = await page.getOperatorList();
    type G = { ctm: Mat; clip: Mat | null };
    type T = { tm: Mat; tlm: Mat; size: number; cs: number; ws: number; lead: number; hs: number; rise: number };
    let g: G = { ctm: [1, 0, 0, 1, 0, 0], clip: null };
    let t: T = { tm: [1, 0, 0, 1, 0, 0], tlm: [1, 0, 0, 1, 0, 0], size: 0, cs: 0, ws: 0, lead: 0, hs: 1, rise: 0 };
    const stack: [G, T][] = [];
    let pendingClip = false;
    const chunks: { y: number; s: string; h: number }[] = [];
    const moveText = (x: number, y: number) => { t.tlm = matMul([1, 0, 0, 1, x, y], t.tlm); t.tm = t.tlm.slice(); };
    const arr = (a: any): Mat => Array.from(a.length === 1 ? a[0] : a) as Mat;
    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const a: any = argsArray[i];
      if (fn === OPS.save) stack.push([{ ...g }, { ...t }]);
      else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) { const s = stack.pop(); if (s) [g, t] = s; }
      else if (fn === OPS.transform) g = { ...g, ctm: matMul(arr(a), g.ctm) };
      else if (fn === OPS.paintFormXObjectBegin) {
        stack.push([{ ...g }, { ...t }]);
        if (a[0]) g = { ...g, ctm: matMul(Array.from(a[0]) as Mat, g.ctm) };
        if (a[1]) g = { ...g, clip: boxAnd(g.clip, boxOf(g.ctm, a[1][0], a[1][1], a[1][2], a[1][3])) };
      }
      else if (fn === OPS.clip || fn === OPS.eoClip) pendingClip = true;
      else if (fn === OPS.constructPath) {
        const mm = a[2];
        if (pendingClip && mm) g = { ...g, clip: boxAnd(g.clip, boxOf(g.ctm, mm[0], mm[1], mm[2], mm[3])) };
        pendingClip = false;
      }
      else if (fn === OPS.beginText) { t.tm = [1, 0, 0, 1, 0, 0]; t.tlm = [1, 0, 0, 1, 0, 0]; }
      else if (fn === OPS.setTextMatrix) { t.tm = arr(a); t.tlm = t.tm.slice(); }
      else if (fn === OPS.setFont) t.size = a[1];
      else if (fn === OPS.setCharSpacing) t.cs = a[0];
      else if (fn === OPS.setWordSpacing) t.ws = a[0];
      else if (fn === OPS.setHScale) t.hs = a[0] / 100;
      else if (fn === OPS.setLeading) t.lead = a[0];
      else if (fn === OPS.setTextRise) t.rise = a[0];
      else if (fn === OPS.moveText) moveText(a[0], a[1]);
      else if (fn === OPS.setLeadingMoveText) { t.lead = -a[1]; moveText(a[0], a[1]); }
      else if (fn === OPS.nextLine) moveText(0, -t.lead);
      else if (fn === OPS.showText || fn === OPS.showSpacedText || fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
        if (fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) moveText(0, -t.lead);
        const glyphs: any[] = (fn === OPS.nextLineSetSpacingShowText ? a[2] : a[0]) || [];
        const dev = matMul(t.tm, g.ctm);
        const [x, y] = matApply(dev, 0, t.rise);
        const size = Math.abs(t.size) || 1;
        let s = '';
        let adv = 0;
        for (const gl of glyphs) {
          if (typeof gl === 'number') { adv += (-gl / 1000) * size * t.hs; if (gl <= -250) s += ' '; continue; }
          if (!gl) continue;
          s += gl.unicode ?? '';
          adv += ((gl.width || 0) * size / 1000 + t.cs + (gl.isSpace ? t.ws : 0)) * t.hs;
        }
        t.tm = matMul([1, 0, 0, 1, adv, 0], t.tm);
        if (!s) continue;
        const n = s.replace(/\s/g, '').length;
        if (inBox(g.clip, x, y)) { chunks.push({ y, s, h: size * (Math.hypot(dev[2], dev[3]) || 1) }); kept += n; }
        else dropped += n;
      }
    }
    let out = '';
    let prev: { y: number; h: number } | null = null;
    for (const c of chunks) {
      if (prev && Math.abs(c.y - prev.y) > Math.max(2, prev.h * 0.5)) out += '\n';
      out += c.s;
      prev = c;
    }
    pages.push(out);
  }
  return { text: pages.join('\n'), kept, dropped };
}

/**
 * 일부 시험지 PDF는 글꼴 인코딩이 깨져 ①②③④⑤가 ! " # $ % 로 추출된다
 * (예: "space, !connecting us … \"Despite … #convey … $having … %reflected").
 * 단어 바로 앞에 붙은 기호가 ! → " → # → $ → % 순서로 나올 때만 원래 번호로 되돌린다.
 * 순서가 맞지 않는 기호(진짜 따옴표 등)는 건드리지 않는다.
 */
export function repairPdfText(text: string): string {
  const symbols = ['!', '"', '#', '$', '%'];
  const circles = ['①', '②', '③', '④', '⑤'];
  // 강한 신호가 없으면 그대로 둔다: 단어 앞에 붙은 !, #, $, % 가 모두 있어야 함
  // 표시가 따옴표 안에 붙는 경우도 있다(예: ‘%improving’)
  const glued = (sym: string) => new RegExp(`(^|[\\s(‘“'])\\${sym}(?=[A-Za-z])`, 'm').test(text);
  if (!['!', '#', '$', '%'].every(glued)) return text;

  let expect = 0;
  return text.replace(/(^|[\s(‘“'])([!"#$%])(?=[A-Za-z])/gm, (m, pre: string, sym: string) => {
    if (sym === symbols[expect]) {
      const out = pre + circles[expect];
      expect = (expect + 1) % 5;
      return out;
    }
    if (sym === '!') { expect = 1; return pre + circles[0]; }
    return m;
  });
}


// ── 지문 원문 복원 ──
// 분석 모델이 긴 자료에서 지문을 줄이거나("Animals argue…", "Our ...") 낱말을 바꿔 쓰는 일이 있다.
// PDF 텍스트 레이어가 있으면 모델이 쓴 지문의 첫 단어들로 원문 위치를 찾아, 원문 그대로 다시 넣는다.
const CIRCLES = '①②③④⑤';
const wordKey = (w: string) => w.replace(/[①②③④⑤]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const HANGUL = /[가-힣]/;

type SrcToken = { key: string; line: number };

function tokenizeSource(lines: string[]): SrcToken[] {
  const toks: SrcToken[] = [];
  lines.forEach((l, i) => {
    for (const w of l.split(/\s+/)) {
      const key = wordKey(w);
      if (key) toks.push({ key, line: i });
    }
  });
  return toks;
}

function findSeq(toks: SrcToken[], keys: string[], from = 0): number {
  if (keys.length === 0) return -1;
  outer: for (let i = from; i + keys.length <= toks.length; i++) {
    for (let j = 0; j < keys.length; j++) if (toks[i + j].key !== keys[j]) continue outer;
    return i;
  }
  return -1;
}

// 지문이 끝나는 줄: 한글이 든 줄(발문·각주·다음 문항 머리), "*"로 시작하는 각주, 줄머리 ①② 선택지 목록
function passageEndLine(lines: string[], startLine: number): number {
  for (let i = startLine + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (HANGUL.test(l) || /^\*/.test(l) || /^\d{1,2}\.\s*$/.test(l)) return i;
    if (/^①/.test(l)) {
      const next = lines.slice(i + 1).find((x) => x.trim());
      if (next && /^②/.test(next.trim())) return i;
    }
  }
  return lines.length;
}

// 배점([3점])과 줄 끝에 이어 붙은 각주("* gravy: 육즙 …")를 뗀다
const stripPassageTail = (t: string) => t
  .replace(/(^|\s)\*{1,3}\s*[A-Za-z][\w\s'’-]*[:：][^A-Za-z]*[가-힣][\s\S]*$/, '')
  .replace(/\s*\[\s*\d(?:\.\d)?\s*점\s*\]/g, '')
  .trim();

// 지문 마지막 줄이 "… into nothingness. [3점]"이면 한글 때문에 지문 밖으로 밀려난다. 그 줄의 영어를 돌려준다
function passageLastWords(line: string | undefined): string {
  const l = (line ?? '').trim();
  const tail = stripPassageTail(l);
  return tail !== l && /[A-Za-z_]/.test(tail) && !HANGUL.test(tail) && !/^[①-⑤]/.test(tail) ? tail : '';
}

// 지문 바로 뒤의 줄머리 ①~⑤ 선택지를 원문 그대로 읽는다(선택지가 여러 줄로 감긴 경우 이어 붙인다)
function readChoices(lines: string[], fromLine: number): string[] {
  const out: string[] = [];
  for (let i = fromLine; i < lines.length && out.length < 5; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    const ci = CIRCLES.indexOf(l[0]);
    if (ci === out.length) { out.push(l); continue; }
    if (out.length > 0 && ci < 0 && !HANGUL.test(l) && !/^\*/.test(l)) { out[out.length - 1] += ' ' + l; continue; }
    if (out.length > 0) break;
    if (HANGUL.test(l) || /^\*/.test(l)) continue; // 각주는 건너뛴다
    break;
  }
  return out.length === 5 ? out.map((c) => c.replace(/\s+/g, ' ')) : [];
}

// 분석 모델이 자료에 없는 지문을 기억으로 지어내 붙이는 일이 있다(어법 4지문 PDF에 30~32번 지문 12개를 추가).
// 지문의 첫 단어들이 원문 어디에도 없으면 그 지문 블록을 통째로 뺀다.
function dropInventedPassages(analysis: string, toks: SrcToken[]): string {
  const header = /(?:^|\n)(?:[ \t=#*]|\d+\.)*PASSAGE\s*\[?\d+\]?\s*:/gi;
  const starts = [...analysis.matchAll(header)].map((m) => m.index!);
  if (starts.length === 0) return analysis;
  // 마지막 지문 블록 뒤의 "5. Grammar Points" 등은 남긴다
  const tailMatch = analysis.slice(starts[starts.length - 1]).match(/\n[ \t]*\#*\s*\**\s*5\.\s*\**\s*Grammar Points/i);
  const tailAt = tailMatch ? starts[starts.length - 1] + tailMatch.index! : analysis.length;
  let out = analysis.slice(0, starts[0]);
  starts.forEach((st, i) => {
    const block = analysis.slice(st, i + 1 < starts.length ? starts[i + 1] : tailAt);
    const body = block.match(/PASSAGE TEXT\**\s*(?:\([^)\n]*\))?\s*:?\s*([\s\S]*?)(?=\n\s*\*{0,2}(?:CHOICES|FOOTNOTES|UNDERLINED TEXT|GIVEN SENTENCE)\b|={3,}|#{2,}|$)/i)?.[1] || '';
    const words = body.replace(/[.…]{2,}|…/g, ' ').split(/\s+/).map(wordKey).filter(Boolean);
    const found = words.length >= 4 && [0, 1, 2, 3].some((k) => findSeq(toks, words.slice(k, k + 4)) >= 0);
    if (found) out += block;
    else console.warn('[analysis] 원문에 없는 지문을 뺐습니다:', words.slice(0, 8).join(' '));
  });
  return out + analysis.slice(tailAt);
}

function restorePassagesFromSource(analysis: string, source: string): string {
  const lines = source.split('\n');
  const toks = tokenizeSource(lines);
  // 영어 원문이 거의 없으면(스캔본 등) 대조할 근거가 없으니 손대지 않는다
  if (toks.length < 80) return analysis;
  analysis = dropInventedPassages(analysis, toks);
  const textRe = /(PASSAGE TEXT\**\s*(?:\([^)\n]*\))?\s*:?\s*)([\s\S]*?)(?=\n\s*\*{0,2}(?:CHOICES|FOOTNOTES|UNDERLINED TEXT|GIVEN SENTENCE)\b|={3,}|#{2,}|$)/gi;
  const choicesFix: { at: number; choices: string[] }[] = [];

  const out = analysis.replace(textRe, (whole, label: string, body: string, offset: number) => {
    const words = body.replace(/[.…]{2,}|…/g, ' ').split(/\s+/).map(wordKey).filter(Boolean);
    if (words.length < 4) return whole;
    // 시작: 모델 지문의 첫 5단어(맞는 곳이 없으면 2~6번째 단어)를 원문에서 찾는다
    let startTok = findSeq(toks, words.slice(0, 5));
    if (startTok < 0) startTok = findSeq(toks, words.slice(1, 6));
    if (startTok < 0) return whole;
    const startLine = toks[startTok].line;
    const endLine = passageEndLine(lines, startLine);
    // 시작 줄 안에서 지문 첫 단어 앞의 글자(번호·발문)는 버린다
    const firstWord = lines[startLine].split(/\s+/).findIndex((w) => wordKey(w) === toks[startTok].key);
    const firstLine = lines[startLine].trim().split(/\s+/).slice(Math.max(0, firstWord)).join(' ');
    const restored = stripPassageTail([firstLine, ...lines.slice(startLine + 1, endLine), passageLastWords(lines[endLine])]
      .map((l) => l.trim()).filter(Boolean).join(' '))
      .replace(/(\w)- (\w)/g, '$1-$2')
      .replace(/\s+/g, ' ').trim();
    const restoredKeys = new Set(restored.split(/\s+/).map(wordKey).filter(Boolean));
    const overlap = words.filter((w) => restoredKeys.has(w)).length / words.length;
    // 원문에서 엉뚱한 곳을 잡았으면(겹치는 단어가 적으면) 모델 지문을 그대로 둔다
    if (overlap < 0.6 || restored.length < 40) return whole;
    const choices = readChoices(lines, endLine);
    if (choices.length) choicesFix.push({ at: offset, choices });
    return label + restored + '\n';
  });

  if (choicesFix.length === 0) return out;
  // 줄여 쓴 선택지("② ... (list continues as in source)")는 원문 선택지로 바꾼다
  return out.replace(/(=== PASSAGE[\s\S]*?)(?==== PASSAGE|$)/g, (block) => {
    const m = block.match(/(CHOICES\**\s*:?\s*)([\s\S]*?)(?=\n\s*\*{0,2}(?:FOOTNOTES|UNDERLINED TEXT|GIVEN SENTENCE)\b|$)/i);
    if (!m) return block;
    const existing = splitChoices(m[2]);
    const bad = existing.length < 5 || existing.some((c) => /\.\.\.|…|continues/i.test(c));
    if (!bad) return block;
    const firstWords = (block.match(/PASSAGE TEXT\**\s*:?\s*([^\n]{0,60})/i)?.[1] || '').split(/\s+/).map(wordKey).filter(Boolean).slice(0, 5);
    const startTok = findSeq(toks, firstWords);
    if (startTok < 0) return block;
    const choices = readChoices(lines, passageEndLine(lines, toks[startTok].line));
    if (!choices.length) return block;
    return block.replace(m[0], m[1] + '\n' + choices.join('\n') + '\n');
  });
}

// 지문 아래 단어 뜻(각주)은 AI가 'None'으로 적고 빠뜨리는 일이 있어, 원문에서 찾아 그대로 넣는다.
function restoreFootnotesFromSource(analysis: string, source: string): string {
  const lines = source.split('\n');
  const toks = tokenizeSource(lines);
  if (toks.length === 0) return analysis;
  const blockRe = /=== PASSAGE[\s\S]*?(?==== PASSAGE|$)/g;
  const startLineOf = (block: string) => {
    const words = (block.match(/PASSAGE TEXT\**\s*(?:\([^)\n]*\))?\s*:?\s*([\s\S]{0,200})/i)?.[1] || '').split(/\s+/).map(wordKey).filter(Boolean);
    if (words.length < 5) return -1;
    let at = findSeq(toks, words.slice(0, 5));
    if (at < 0) at = findSeq(toks, words.slice(1, 6));
    return at < 0 ? -1 : toks[at].line;
  };
  const starts = (analysis.match(blockRe) || []).map(startLineOf).filter((n) => n >= 0);
  return analysis.replace(blockRe, (block) => {
    const start = startLineOf(block);
    if (start < 0) return block;
    // 이 지문 시작부터 다음 지문(또는 다음 문항 번호) 전까지만 본다
    const end = Math.min(lines.length, ...starts.filter((n) => n > start));
    const body = block.toLowerCase();
    const notes: string[] = [];
    for (let i = start; i < end; i++) {
      const l = lines[i].trim();
      if (i > start && /^\d{1,2}\s*[.)]\s*\S/.test(l)) break;
      const note = l.match(/(?:^|\s)(\*{1,3}\s*[A-Za-z][\w\s'’-]*[:：]\s*\S.*)$/)?.[1];
      if (!note) continue;
      // 다른 지문의 각주가 섞이지 않게, 뜻을 단 낱말이 이 지문에 있을 때만 넣는다
      const head = note.match(/^\*+\s*([A-Za-z]+)/)![1].toLowerCase();
      if (body.includes(head.slice(0, Math.max(3, head.length - 2)))) notes.push(note);
    }
    if (!notes.length) return block;
    const filled = `FOOTNOTES:\n${notes.join('\n')}\n`;
    const footRe = /\*{0,2}FOOTNOTES\**\s*:?[\s\S]*?(?=\n\s*\*{0,2}(?:UNDERLINED TEXT|GIVEN SENTENCE|CHOICES)\b|={3,}|#{2,}|$)/i;
    return footRe.test(block) ? block.replace(footRe, () => filled.trimEnd()) : `${block.trimEnd()}\n${filled}\n`;
  });
}

const BLANK = '____________';

// 원본에 빈칸 표시가 아예 없는 빈칸 문제가 있다("Observation revealed that were the primary cause").
// 선택지를 보고 빠진 자리를 찾아 빈칸을 넣고, 선생님이 확인하도록 표시를 남긴다.
async function inferMissingBlanks(analysis: string): Promise<string> {
  const blocks = analysis.split(/(?==== PASSAGE)/);
  const parsed = blocks.map((b) => parsePassagesFromAnalysis(b)[0]);
  return (await Promise.all(blocks.map(async (block, i) => {
    const p = parsed[i];
    if (!p || p.blankNote !== 'missing' || p.choices.length !== 5) return block;
    const flat = p.text.replace(/\s+/g, ' ');
    try {
      const raw = await groqChat([{ role: 'user', content: `아래 영어 지문은 빈칸 문제인데 빈칸 표시가 지워졌다. 선택지가 들어가야 문장이 완성되는 자리, 곧 말이 빠져 문법이 어긋난 자리를 한 곳 찾아라.

지문: ${flat}

선택지:
${p.choices.join('\n')}

빠진 자리 바로 앞 낱말 4개와 바로 뒤 낱말 4개를 지문 글자 그대로 적는다. 문장 끝이면 after에 문장부호를 적는다.
Return ONLY JSON: {"before":"...","after":"..."}` }], 1500, 'Return ONLY valid JSON.', { response_format: { type: 'json_object' } }, [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]);
      const j = parseJsonLoose(raw);
      const before = String(j?.before ?? '').trim(), after = String(j?.after ?? '').trim();
      const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      if (before.split(/\s+/).length < 2 || !after) return block;
      const re = new RegExp(`(${esc(before)})(\\s*)(${esc(after)})`, 'g');
      if ([...block.matchAll(re)].length !== 1) return block;
      return block.replace(re, (_m, x: string, _s, y: string) => `${x} ${BLANK} ${y}`).replace(/(QUESTION STEM)/i, 'BLANK INFERRED: yes\n$1');
    } catch (e) {
      console.error('빈칸 자리 찾기 실패:', e);
      return block;
    }
  }))).join('');
}

// ── 분석에서 빠진 지문 복구 ──
// AI가 긴 자료에서 지문 하나를 통째로 빠뜨리는 경우가 있어(예: 어법 4지문 중 3지문만 출력),
// 원문에서 ①~⑤가 한 벌씩 들어 있는 지문을 직접 찾아 두고, 분석 결과에 없는 지문은 그대로 덧붙인다.
const normWs = (t: string) => t.replace(/\s+/g, ' ').trim();

function findCircleChainPassages(text: string): string[] {
  const lines = text.split('\n');
  const isProse = (l: string) => {
    const t = l.trim();
    if (!t) return false;
    if (/^Q\.|^\d{1,3}\.?$|^\*{1,3}\s*\w+\s*[:：]/.test(t)) return false;
    return /[A-Za-z]{2,}/.test(t);
  };
  const passages: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].includes('①')) { i++; continue; }
    // ⑤가 나오는 줄 찾기 (최대 40줄)
    let end = -1;
    for (let k = i; k < Math.min(lines.length, i + 40); k++) {
      if (lines[k].includes('⑤')) { end = k; break; }
    }
    if (end < 0) { i++; continue; }
    let start = i;
    while (start > 0 && isProse(lines[start - 1]) && !lines[start - 1].includes('⑤')) start--;
    while (end + 1 < lines.length && isProse(lines[end + 1]) && !lines[end + 1].includes('①')) end++;
    passages.push(lines.slice(start, end + 1).join('\n').trim());
    i = end + 1;
  }
  return passages;
}

function appendMissingChainPassages(analysis: string, chains: string[]): string {
  if (chains.length === 0) return analysis;
  const snippet = (p: string) => normWs(p.slice(p.indexOf('①') + 1)).slice(0, 40);
  let out = analysis;
  chains.forEach((p, idx) => {
    const snip = snippet(p);
    if (snip.length <= 10 || normWs(out).includes(snip)) return;
    const irrelevant = circlesStartSentences(p);
    const block = `=== PASSAGE ${idx + 1}: — ${irrelevant ? '무관한 문장' : '어법성판단'} ===

QUESTION STEM: ${irrelevant ? '다음 글에서 전체 흐름과 관계 없는 문장은?' : '다음 글의 밑줄 친 부분 중, 어법상 틀린 것은?'}

PASSAGE TEXT:
${p}

CHOICES:
① ② ③ ④ ⑤

FOOTNOTES: None

`;
    // 원문 순서를 지키도록, 뒤에 오는 지문 중 분석에 들어 있는 첫 지문의 블록 앞에 끼워 넣는다
    let insertAt = -1;
    for (const later of chains.slice(idx + 1)) {
      const words = snippet(later).split(' ').slice(0, 4).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const m = new RegExp(words.join('\\s+')).exec(out);
      if (m) {
        const headerIdx = out.lastIndexOf('=== PASSAGE', m.index);
        if (headerIdx >= 0) { insertAt = headerIdx; break; }
      }
    }
    if (insertAt < 0) {
      const gp = out.search(/\n\s*\**\s*5\.\s*Grammar Points/i);
      insertAt = gp >= 0 ? gp + 1 : out.length;
    }
    out = out.slice(0, insertAt) + block + out.slice(insertAt);
  });
  return out;
}

// 발문이 깨져서 들어오면(예: "글밑차줄A차친부차,차상음차틀린차례2것차은?") 유형별 표준 발문으로 바꾼다
const STANDARD_STEMS: [RegExp, string][] = [
  [/어휘|낱말/, '다음 글의 밑줄 친 부분 중, 문맥상 낱말의 쓰임이 적절하지 않은 것은?'],
  [/알맞은\s*표현|네모/, '(A), (B), (C)의 각 네모 안에서 어법에 맞는 표현으로 가장 적절한 것은?'],
  [/어법/, '다음 글의 밑줄 친 부분 중, 어법상 틀린 것은?'],
  [/요약/, '다음 글의 내용을 한 문장으로 요약하고자 한다. 빈칸 (A), (B)에 들어갈 말로 가장 적절한 것은?'],
  [/빈칸/, '다음 빈칸에 들어갈 말로 가장 적절한 것은?'],
  [/순서/, '주어진 글 다음에 이어질 글의 순서로 가장 적절한 것은?'],
  [/삽입/, '글의 흐름으로 보아, 주어진 문장이 들어가기에 가장 적절한 곳은?'],
  [/무관|관계\s*없/, '다음 글에서 전체 흐름과 관계 없는 문장은?'],
  [/함의/, '밑줄 친 부분이 다음 글에서 의미하는 바로 가장 적절한 것은?'],
  [/목적/, '다음 글의 목적으로 가장 적절한 것은?'],
  [/심경/, '다음 글에 드러난 심경으로 가장 적절한 것은?'],
  [/주장/, '다음 글에서 필자가 주장하는 바로 가장 적절한 것은?'],
  [/요지/, '다음 글의 요지로 가장 적절한 것은?'],
  [/주제/, '다음 글의 주제로 가장 적절한 것은?'],
  [/제목/, '다음 글의 제목으로 가장 적절한 것은?'],
];
// 발문이 없는 자료(번호와 지문만 있는 PDF)는 모델이 ①~⑤만 보고 어법으로 오인하는 일이 있어,
// 모의고사 문항 번호와 ①~⑤ 위치로 유형을 바로잡는다.
const MOCK_EXAM_TYPES: [number, number, string][] = [
  [18, 18, '목적'], [19, 19, '심경'], [20, 20, '주장'], [21, 21, '함의 추론'], [22, 22, '요지'],
  [23, 23, '주제'], [24, 24, '제목'], [29, 29, '어법성판단'], [30, 30, '어휘 적절성'],
  [31, 34, '빈칸추론'], [35, 35, '무관한 문장'], [36, 37, '순서 배열'], [38, 39, '문장 삽입'], [40, 40, '요약문'],
];
function circlesStartSentences(text: string): boolean {
  const marks = [...text.matchAll(/[①②③④⑤]/g)];
  if (marks.length < 5) return false;
  return marks.every(m => {
    const before = text.slice(0, m.index).trimEnd();
    const after = text.slice(m.index! + 1).trimStart();
    return /[.?!"”’)]$/.test(before) && /^[A-Z“"‘']/.test(after);
  });
}
function inferQuestionType(qNum: number | null, qType: string, rawStem: string, text: string): string {
  const stemGiven = /것은|적절|고르|쓰시오|하시오|다음\s*글|알맞은|찾아|곳은|문장은/.test(rawStem);
  if (stemGiven) return qType;
  const byNum = qNum ? MOCK_EXAM_TYPES.find(([a, b]) => qNum >= a && qNum <= b)?.[2] : undefined;
  const hasCircles = /①[\s\S]*⑤/.test(text);
  if (circlesStartSentences(text)) {
    // 문장 맨 앞마다 번호가 있으면 무관한 문장(또는 번호가 38·39면 문장 삽입)이지 어법이 아니다
    return byNum && /삽입|무관/.test(byNum) ? byNum : '무관한 문장';
  }
  if (byNum && (hasCircles || !/어법|어휘|무관|삽입/.test(byNum))) return byNum;
  return qType;
}

// 빈칸이 PDF에서 밑줄 선으로 그려져 있으면 텍스트로는 "are ."처럼 빈칸이 사라진다 → ____ 로 되살린다
function restoreBlank(text: string, qType: string): string {
  if (!/빈칸/.test(qType) || /_{2,}/.test(text)) return text;
  return text.replace(/([A-Za-z,])[ \t]+([.,;:?!])/, '$1 ____________$2');
}

// 스캔본을 글자 인식하면 "다음 관의 묑줄 친 부분 중, … 윁윈하지 않은 것은?"처럼 모양이 비슷한 글자로 깨진다.
// 표준 발문과 거의 같은데 몇 글자만 다르면 표준 발문으로 바로잡는다([3점] 표시는 살린다).
function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
function snapToStandardStem(stem: string): string {
  // 배점 표시도 "[3윐]", "[3 ]"처럼 깨져 들어오므로 숫자만 살려 "[3점]"으로 다시 쓴다
  const pointRe = /\[\s*(\d+(?:\.\d+)?)\s*[^\]\s\d]?\s*\]/;
  const pm = stem.match(pointRe);
  const points = pm ? `[${pm[1]}점]` : '';
  const core = stem.replace(pointRe, '').replace(/(?:^|\s)점(?=\s*\?)/, '')
    .replace(/^\s*[\d~～\-–\[\]\s.]*/, '').replace(/\]\s*$/, '').trim();
  const squash = (t: string) => t.replace(/[\s,.?]/g, '');
  let best = '';
  let bestRatio = 1;
  // 여러 문항을 묶는 "[31~34] 다음 빈칸에 … 고르시오." 발문도 후보에 넣는다
  const candidates = [...STANDARD_STEMS.map(([, std]) => std), '다음 빈칸에 들어갈 말로 가장 적절한 것을 고르시오.'];
  for (const std of candidates) {
    const a = squash(core), b = squash(std);
    const ratio = editDistance(a, b) / Math.max(a.length, b.length);
    if (ratio < bestRatio) { bestRatio = ratio; best = std; }
  }
  if (!best || bestRatio > 0.25) return stem;
  return points ? `${best} ${points}` : best;
}

function fixStem(stem: string, questionType: string): string {
  // 라벨 괄호를 벗기는 정리 과정에서 "[3점]"의 닫는 괄호까지 잘리는 경우 복구
  if ((stem.match(/\[/g) || []).length > (stem.match(/\]/g) || []).length) stem = stem + ']';
  const looksValid = /것은|적절|고르|쓰시오|하시오|다음\s*글|알맞은|찾아|곳은|문장은/.test(stem);
  if (stem && looksValid) return snapToStandardStem(stem);
  const std = STANDARD_STEMS.find(([re]) => re.test(questionType));
  return std ? std[1] : '';
}

/**
 * PDF base64 → 페이지별 PNG 이미지로 렌더링 (텍스트 레이어가 없는 스캔본 PDF용 폴백).
 * pdf-parse가 빈 텍스트를 반환하는 스캔 PDF를 비전 모델(OCR)로 처리할 수 있게 변환한다.
 */
async function renderPdfPagesToImages(
  base64: string,
  maxPages = 6
): Promise<{ base64: string; mediaType: string }[]> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // 서버에서는 pdfjs가 워커 파일을 동적 import하는데, Vercel 파일 추적에서 빠져 배포본 렌더링이 실패한다.
  // 워커를 정적 경로로 미리 불러와 globalThis.pdfjsWorker에 넣으면 pdfjs가 그것을 그대로 쓴다.
  const g = globalThis as any;
  // @ts-ignore — 워커 파일에는 타입 선언이 없다
  if (!g.pdfjsWorker) g.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');

  const data = Buffer.from(base64, 'base64');
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(data) }).promise;
  const numPages = Math.min(doc.numPages, maxPages);

  const images: { base64: string; mediaType: string }[] = [];
  for (let i = 1; i <= numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx as any, viewport, canvas: canvas as any }).promise;
    images.push({ base64: canvas.toBuffer('image/png').toString('base64'), mediaType: 'image/png' });
  }
  return images;
}

const ANALYSIS_PROMPT = `You are analyzing English lesson material for a Korean English teacher.

==== ABSOLUTE RULES — NEVER VIOLATE ====
1. NEVER change the question type. Identify EXACTLY what type of question it is from the original.
2. Copy ALL reading passages WORD FOR WORD, CHARACTER FOR CHARACTER, exactly as they appear.
3. ①②③④⑤ markers INSIDE passage text (어법성판단): MUST be preserved in the passage text — do NOT move them to choices, do NOT delete them.
4. ____ blanks (빈칸추론): MUST be preserved exactly as written.
5. (A)(B)(C) sections (글의순서): MUST be preserved in the passage text.
6. NEVER paraphrase, summarize, or rewrite any part of the passage.
7. NEVER ask a clarifying question or request additional material, even if the given text contains ONLY the passages with no question stems/choices/underlined text visible. In that case, write "Not provided in the source" for the missing fields and immediately proceed to extract every passage that IS present. Your reply must ALWAYS start directly with "1. Grade/Level" (the requested output format below) — never with a conversational sentence, an apology, or a request for more information.
8. A "PASSAGE" is defined by having its OWN exam question number and question type (목적/주제/제목/어법성판단/빈칸추론/etc). If the source material presents ONE reading passage broken across multiple lines labeled "문장 1", "문장 2", "Sentence 1", "①②③...", or similar sequential sentence labels — with NO separate question stem or answer choices between them — this is ONE passage split for line-by-line teaching, NOT multiple passages. MERGE all of these sentences IN ORDER into a SINGLE PASSAGE TEXT block (strip the "문장 N" labels, join the sentences into continuous prose), and emit only ONE "=== PASSAGE ===" entry for it. NEVER create a separate PASSAGE block per sentence.
===========================================

HOW TO IDENTIFY QUESTION TYPE — READ THE QUESTION CAREFULLY:

COMPREHENSION TYPES (5 Korean/English phrase choices):
- 목적: "다음 글의 목적으로 가장 적절한 것은?" — writer's purpose
- 심경: "다음 글에 드러난 심경/심경 변화로 가장 적절한 것은?" — mood or mood change
- 주장: "다음 글에서 필자가 주장하는 바로 가장 적절한 것은?" — writer's argument/claim
- 함의: "밑줄 친 [표현]이 다음 글에서 의미하는 바로 가장 적절한 것은?" — implied meaning of underlined expression
- 요지: "다음 글의 요지로 가장 적절한 것은?" — main point
- 주제: "다음 글의 주제로 가장 적절한 것은?" — topic/subject
- 제목: "다음 글의 제목으로 가장 적절한 것은?" — title
- 지칭: "밑줄 친 (a)~(e) 중에서 가리키는 대상이 나머지 넷과 다른 것은?" — referent identification

LANGUAGE TYPES:
- 어법성판단: "밑줄 친 부분 중, 어법상 틀린 것은?" — GRAMMAR errors; ①②③④⑤ inline in passage marking words/phrases
- 어휘 적절성: "밑줄 친 낱말 중, 문맥상 낱말의 쓰임이 적절하지 않은 것은?" — VOCABULARY wrong in context; ①②③④⑤ inline marking individual words
  *** CRITICAL: vocabulary question → "어휘 적절성" / grammar question → "어법성 판단". DIFFERENT types even though both use ①②③④⑤ inline. ***
- 알맞은표현(어법): "(A)(B)(C) 각 네모에서 어법에 맞는 표현" with [word1/word2] choices in text

STRUCTURE TYPES:
- 빈칸추론: passage has ____ blank(s); choices are words/phrases to fill in the blank
- 글의순서: "주어진 글 다음에 이어질 글의 순서로 가장 적절한 것은?" — arrange (A)(B)(C) paragraphs; choices like "(A)-(C)-(B)"
  *** CRITICAL: If choices are word/phrase pairs like "① In addition — However" or "① certain — eliminate" → this is NOT 글의순서. It is 빈칸추론 with two blanks (A)(B). ***
- 흐름과무관한문장: "전체 흐름과 관계 없는 문장은?" — ①②③④⑤ at START of sentences, find the irrelevant one
- 문장삽입: "주어진 문장이 들어가기에 가장 적절한 곳은?" — ①②③④⑤ mark INSERTION POINTS between sentences; a separate "given sentence" must be noted
- 요약문완성: "다음 글의 내용을 한 문장으로 요약하고자 한다. 빈칸 (A), (B)에 들어갈 말로..." — passage + summary sentence with TWO blanks (A) and (B); choices are word pairs like "① (A)certain — (B)eliminate"

Please extract and provide:

1. Grade/Level
2. Learning Objectives (3-5 items)
3. Complete Vocabulary List — MINIMUM 12 words per passage, ALL important words, verbs, adjectives, nouns, phrases, collocations:
   Format: word / 한국어뜻 / English example sentence
4. For EACH passage:
   === PASSAGE [N]: [question number] — [question type] ===

   QUESTION STEM: [the Korean question sentence EXACTLY as printed, including point marks like [3점], e.g. "다음 빈칸에 들어갈 말로 가장 적절한 것은?"]

   PASSAGE TEXT (copy EXACTLY, do NOT change anything):
   [For 어법성판단: copy every character including the ①②③④⑤ markers exactly where they appear in the text]
   [For 빈칸추론: keep ____ exactly]
   [For 글의순서: keep (A)(B)(C) structure]

   CHOICES (copy EXACTLY from original):
   [For 어법성판단 / 어휘 적절성: "① ② ③ ④ ⑤" — these circle numbers ARE the answer choices]
   [For 알맞은표현(어법): table with (A)(B)(C) columns. Copy each row: "① [A] - [B] - [C]", "② ...", etc. NEVER use JSON objects.]
   [For 문장삽입: copy the GIVEN SENTENCE as a special note, then choices are "① ② ③ ④ ⑤"]
   [For 요약문완성: copy all 5 word-pair choices verbatim, e.g. "① (A)certain — (B)eliminate"]
   [For others: copy all 5 choices ①②③④⑤ verbatim]

   FOOTNOTES: [glossary notes printed under the passage EXACTLY as written, one per line, e.g. "*verbatim: 글자 그대로" — write "None" if there are none. Do NOT put them inside PASSAGE TEXT.]

   UNDERLINED TEXT: [exact phrase underlined in the original — required for 함의 type]
   GIVEN SENTENCE: [for 문장삽입 only — copy the sentence that needs to be inserted]
5. Grammar Points
6. Exercise Types`;



export async function analyzeTextContent(text: string): Promise<string> {
  const result = await groqChat(
    [{ role: 'user', content: `${ANALYSIS_PROMPT}\n\n--- 텍스트 ---\n${text}` }],
    8000,
    'You are an expert at extracting content from English lesson materials. Your most critical job is to copy ALL reading passages EXACTLY as written. Never summarize. Never ask a clarifying question or refuse — always attempt extraction with whatever is given and mark missing fields as not provided.'
  );
  // PDF와 똑같이, AI가 줄이거나 빠뜨린 부분(순서 배열의 (A)(B)(C) 등)을 붙여 넣은 원문에서 되살린다
  return inferMissingBlanks(restoreFootnotesFromSource(restorePassagesFromSource(appendMissingChainPassages(result, findCircleChainPassages(text)), text), text));
}

export async function analyzeLessonMaterial(
  files: { type: 'image' | 'pdf'; base64: string; mediaType: string }[]
): Promise<string> {
  const imageFiles = files.filter((f) => f.type === 'image');
  const pdfFiles  = files.filter((f) => f.type === 'pdf');

  if (imageFiles.length === 0 && pdfFiles.length === 0) {
    throw new Error('파일을 업로드해주세요. JPG, PNG, PDF 형식을 지원합니다.');
  }

  /* ── PDF 처리: 텍스트 추출 후 텍스트 전용 분석 (텍스트 레이어 없는 스캔본은 이미지 렌더링 후 비전 처리) ── */
  if (pdfFiles.length > 0 && imageFiles.length === 0) {
    const texts: string[] = [];
    const renderedImages: { base64: string; mediaType: string }[] = [];

    for (const f of pdfFiles) {
      let extracted = '';
      try {
        extracted = (await extractPdfText(f.base64)).trim();
      } catch (e) {
        console.error('extractPdfText failed:', e);
      }
      if (extracted) {
        texts.push(extracted);
        continue;
      }
      // 텍스트 레이어가 없는 스캔본 PDF → 페이지를 이미지로 렌더링해 비전 모델로 처리
      try {
        const pages = await renderPdfPagesToImages(f.base64, 6 - renderedImages.length);
        renderedImages.push(...pages);
      } catch (e) {
        console.error('renderPdfPagesToImages failed:', e);
      }
    }

    if (texts.length === 0 && renderedImages.length === 0) {
      throw new Error('PDF 파일을 읽을 수 없습니다. 파일이 손상되었거나 지원되지 않는 형식일 수 있습니다. 다른 PDF로 다시 시도하거나 페이지를 JPG/PNG로 변환해 업로드해주세요.');
    }

    if (renderedImages.length > 0) {
      const promptText = texts.length > 0
        ? `Additional text from PDF:\n${texts.join('\n\n')}\n\n${ANALYSIS_PROMPT}`
        : ANALYSIS_PROMPT;
      const visionResult = await groqVision(
        renderedImages,
        promptText,
        'You are an expert at extracting content from English lesson material images and text. Copy ALL reading passages EXACTLY as written. Never summarize. Never ask a clarifying question or refuse — always attempt extraction with whatever is given and mark missing fields as not provided.'
      );
      return texts.length ? inferMissingBlanks(restoreFootnotesFromSource(restorePassagesFromSource(visionResult, texts.join('\n')), texts.join('\n'))) : visionResult;
    }

    const combined = texts.join('\n\n--- 다음 파일 ---\n\n');
    const chains = findCircleChainPassages(combined);
    const countHint = chains.length >= 2
      ? `\n\nIMPORTANT: The source contains ${chains.length} separate passages that each have their own ①②③④⑤ markers. You MUST output EXACTLY ${chains.length} "=== PASSAGE ===" blocks, one for each, in order. Never skip or merge any of them.`
      : '';
    const result = await groqChat(
      [{ role: 'user', content: `${ANALYSIS_PROMPT}${countHint}\n\n--- PDF 추출 텍스트 ---\n${combined}` }],
      8000,
      'You are an expert at extracting content from English lesson materials. Your most critical job is to copy ALL reading passages EXACTLY as written. Never summarize. Never ask a clarifying question or refuse — always attempt extraction with whatever is given and mark missing fields as not provided.'
    );
    return inferMissingBlanks(restoreFootnotesFromSource(restorePassagesFromSource(appendMissingChainPassages(result, chains), combined), combined));
  }

  /* ── 이미지 처리 (PDF 혼합 포함) ── */
  let promptText = ANALYSIS_PROMPT;
  const renderedPdfImages: { base64: string; mediaType: string }[] = [];

  // PDF가 함께 있으면 텍스트로 추가 (텍스트 레이어 없는 스캔본은 이미지로 렌더링)
  if (pdfFiles.length > 0) {
    const texts: string[] = [];
    for (const f of pdfFiles) {
      let extracted = '';
      try {
        extracted = (await extractPdfText(f.base64)).trim();
      } catch { /* 아래에서 이미지 렌더링 폴백 */ }
      if (extracted) {
        texts.push(extracted);
      } else {
        try {
          const pages = await renderPdfPagesToImages(f.base64, 6 - imageFiles.length - renderedPdfImages.length);
          renderedPdfImages.push(...pages);
        } catch (e) {
          console.error('renderPdfPagesToImages failed:', e);
        }
      }
    }
    if (texts.length > 0) {
      promptText = `Additional text from PDF:\n${texts.join('\n\n')}\n\n${ANALYSIS_PROMPT}`;
    }
  }

  return groqVision(
    [...imageFiles, ...renderedPdfImages].slice(0, 6),
    promptText,
    'You are an expert at extracting content from English lesson material images and text. Copy ALL reading passages EXACTLY as written. Never summarize. Never ask a clarifying question or refuse — always attempt extraction with whatever is given and mark missing fields as not provided.'
  );
}

// ── 내신대비용: 지문 텍스트만 추출하여 passage 슬라이드 생성 ──
async function generateNaeshinSlides(
  analysis: string,
  files: { type: 'image' | 'pdf'; base64: string; mediaType: string }[]
): Promise<SlideItem[]> {
  const imageFiles = files.filter((f) => f.type === 'image');

  // AI는 cover, objectives, passage만 생성 — 나머지는 코드에서 직접 삽입
  const promptText = `Here is the analyzed lesson material:
===
${analysis}
===

Extract passage texts for a 내신대비(exam prep) lesson. Return ONLY valid JSON.

RULES:
- Extract ONLY the passage text. Copy WORD FOR WORD.
- Remove ①②③④⑤ circle numbers from passage text.
- Remove ____ blanks (fill with the correct word if known, otherwise remove).
- Remove (A)(B)(C) labels and merge into one continuous paragraph.
- NO question types, NO choices, NO annotations.

Return this exact JSON:
{
  "title": "Lesson title (e.g. 1학기 기말고사 대비)",
  "subtitle": "Grade/Unit (e.g. 고2 · 모의고사)",
  "objectives": ["~을 이해할 수 있다.", "~을 설명할 수 있다.", "~을 파악할 수 있다."],
  "passages": [
    { "title": "PASSAGE 1", "text": "Full clean passage text here." },
    { "title": "PASSAGE 2", "text": "Full clean passage text here." }
  ]
}`;

  const systemMsg = 'Extract passage texts exactly as written. Return ONLY valid JSON.';

  let text: string;
  if (imageFiles.length > 0) {
    // 이미지가 있으면 Groq 비전 모델(Qwen)로 재확인
    text = await groqVision(imageFiles.slice(0, 6), promptText, systemMsg);
  } else {
    // compound 계열(agentic)은 분석 텍스트를 그대로 되돌려 넣는 이 프롬프트에서 가끔
    // 자체 도구 호출을 시도하며 413을 반환하는 경우가 있어, 결정적 추출 작업이므로
    // 도구 호출이 없는 STRUCTURED_MODEL을 사용한다.
    text = await groqChat(
      [{ role: 'user', content: promptText }],
      4000,
      systemMsg,
      undefined,
      [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
    );
  }
  let jsonStr = text;
  const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) jsonStr = codeBlockMatch[1];
  else { const i = text.indexOf('{'); if (i >= 0) jsonStr = text.slice(i); }

  let parsed: any;
  try { parsed = JSON.parse(jsonStr); } catch {
    try {
      let s = jsonStr.replace(/,\s*$/, '');
      let b = 0, br = 0, inStr = false, esc = false;
      for (const c of s) {
        if (esc) { esc = false; continue; }
        if (c === '\\' && inStr) { esc = true; continue; }
        if (c === '"') { inStr = !inStr; continue; }
        if (!inStr) { if (c==='{') b++; else if (c==='}') b--; else if (c==='[') br++; else if (c===']') br--; }
      }
      for (let i=0;i<br;i++) s+=']'; for (let i=0;i<b;i++) s+='}';
      parsed = JSON.parse(s);
    } catch { throw new Error('내신대비 슬라이드 생성 실패: JSON 파싱 오류'); }
  }

  if (!parsed?.passages) throw new Error('내신대비 슬라이드 생성 실패');

  // 표지/학습목표 + 지문 슬라이드 반환 — 단어/퀴즈/피드백은 route에서 순서대로 조합
  const slides: SlideItem[] = [];
  let idx = 0;

  slides.push({
    id: `slide-${idx}`, projectId: '', order: ++idx,
    type: 'cover', layout: 'title-content',
    data: { title: parsed.title || '영어 수업', subtitle: parsed.subtitle || '' },
    approved: false,
  });
  slides.push({
    id: `slide-${idx}`, projectId: '', order: ++idx,
    type: 'objectives', layout: 'title-content',
    data: {
      title: '학습 목표',
      items: parsed.objectives?.length ? parsed.objectives : ['지문을 정확히 이해할 수 있다.', '핵심 어휘를 파악할 수 있다.', '글의 논리적 흐름을 파악할 수 있다.'],
    },
    approved: false,
  });

  for (const p of (parsed.passages || [])) {
    slides.push({
      id: `slide-${idx}`, projectId: '', order: ++idx,
      type: 'passage', layout: 'title-content',
      data: {
        title: p.title || `PASSAGE ${idx}`,
        passage: { text: p.text || '', questionNumber: undefined, questionType: '', underlinedText: '' },
        choices: [],
      },
      approved: false,
    });
  }

  return slides;
}

// 타이틀 기반 타입 추론 (AI가 type 필드를 빠뜨릴 때 대비)
function inferType(s: any): SlideItem['type'] {
  const t = String(s.type || '').toLowerCase().trim();
  const title = String(s.title || s.data?.title || '').toLowerCase();

  // type 필드가 유효한 값이면 그대로 사용
  const valid = ['cover','feedback','assignment-feedback','common-qa','objectives','vocabulary','passage','grammar','exercise','ox-quiz','ox-answer','grammar-quiz','grammar-answer','summary','micro-feedback'];
  if (valid.includes(t)) return t as SlideItem['type'];

  // type 필드가 없거나 'custom'이면 title로 추론
  if (title.includes('과제 피드백') || title.includes('assignment') || title.includes('숙제')) return 'assignment-feedback';
  if (title.includes('공통질문') || title.includes('common') || title.includes('질문 풀이')) return 'common-qa';
  if (title.includes('feedback') || title.includes('지난') || title.includes('warm') || title.includes('복습')) return 'feedback';
  if (title.includes('passage') || title.includes('지문') || title.includes('reading')) return 'passage';
  if (title.includes('어휘') || title.includes('vocabulary') || title.includes('vocab')) return 'vocabulary';
  if (title.includes('어법') && (title.includes('정답') || title.includes('answer'))) return 'grammar-answer';
  if (title.includes('어법') || title.includes('grammar quiz') || title.includes('어법 퀴즈')) return 'grammar-quiz';
  if (title.includes('정답') || title.includes('ox-answer') || title.includes('answer')) return 'ox-answer';
  if (title.includes('o/x') || title.includes('ox') || title.includes('내용 확인') || title.includes('퀴즈')) return 'ox-quiz';
  if (title.includes('학습 목표') || title.includes('objectives') || title.includes('목표')) return 'objectives';
  if (title.includes('정리') || title.includes('summary')) return 'summary';
  if (title.includes('되돌아보기') || title.includes('reflection')) return 'micro-feedback';
  if (title.includes('grammar') || title.includes('문법')) return 'grammar';
  if (title.includes('cover') || title.includes('단원') || title.includes('unit')) return 'cover';

  return 'custom';
}

// ── 선택지 파싱: 줄바꿈 또는 인라인(①②③④⑤ 구분) 모두 처리 ──
function splitChoices(raw: string): string[] {
  const circleNums = ['①','②','③','④','⑤'];
  // 줄 단위로 먼저 시도
  const byLine = raw.split('\n').map(l => l.trim()).filter(l => /^[①②③④⑤]/.test(l));
  if (byLine.length >= 2) return byLine.slice(0, 5);
  // 인라인: ①...②...③...④...⑤... 패턴 분리
  const inline = raw.replace(/\n/g, ' ');
  const parts = inline.split(/(?=[②③④⑤])/);
  if (parts.length >= 2) {
    return parts.map(p => p.trim()).filter(p => /^[①②③④⑤]/.test(p)).slice(0, 5);
  }
  // 첫 번째 ①로 시작하는 전체를 인라인으로 분리
  const firstIdx = inline.search(/[①②③④⑤]/);
  if (firstIdx === -1) return byLine.slice(0, 5);
  const fromFirst = inline.slice(firstIdx);
  if (fromFirst) {
    const result: string[] = [];
    let cur = '';
    for (let i = 0; i < fromFirst.length; i++) {
      if (circleNums.includes(fromFirst[i]) && cur) {
        result.push(cur.trim());
        cur = fromFirst[i];
      } else {
        cur += fromFirst[i];
      }
    }
    if (cur) result.push(cur.trim());
    return result.slice(0, 5);
  }
  return byLine.slice(0, 5);
}

// AI가 값이 없을 때 채워넣는 "*Not provided*" 류의 플레이스홀더 텍스트를 빈 문자열로 정리
function cleanPlaceholder(raw: string): string {
  const t = raw.trim().replace(/^\*+|\*+$/g, '').trim();
  if (!t) return '';
  if (/not provided|not specified|not given|not applicable|none provided|^none\.?$|^n\/?a\.?$|없음|해당\s*없음/i.test(t)) return '';
  return t;
}

// ── 분석 텍스트에서 지문 파싱 (토큰 절약) ──
function parsePassagesFromAnalysis(analysis: string): Array<{
  questionNumber: number | null;
  questionType: string;
  text: string;
  choices: string[];
  underlinedText: string;
  givenSentence: string;
  stem?: string;
  footnotes?: string[];
  blankNote?: 'inferred' | 'missing';
}> {
  const passages: ReturnType<typeof parsePassagesFromAnalysis> = [];

  // PASSAGE 머리줄로 나눈다. 비전 분석은 이미지마다 따로 돌아 머리줄 모양이 제각각이다
  // ("=== PASSAGE 1:", "### PASSAGE 1:", "4. PASSAGE 1:", "PASSAGE [1]:") — 한 가지 모양만 골라
  // 나누면 다른 모양의 지문이 앞 지문 블록에 묻혀 통째로 빠진다. "PASSAGE TEXT"는 숫자가 없어 제외된다.
  const headerPattern = /(?:^|\n)(?:[ \t=#*]|\d+\.)*PASSAGE\s*\[?\d+\]?\s*:/gi;
  let blocks: string[] = analysis.split(headerPattern).slice(1);

  // 블록 끝에 붙은 다음 섹션(5. Grammar Points, 6. Exercise Types, 다음 이미지의 1. Grade/Level …)을 잘라낸다.
  // 안 자르면 마지막 항목(각주 등)이 이 섹션들까지 삼켜 슬라이드에 그대로 찍힌다.
  const blockEnd = /\n[ \t]*(?:-{3}\s*다음 (?:이미지|파일)\s*-{3}|\#*\s*\**\s*\d+\.\s*\**\s*(?:Grammar Points|Exercise Types|Grade\s*\/?\s*Level|Learning Objectives|Complete Vocabulary))/i;
  blocks = blocks.map((b) => {
    const m = b.match(blockEnd);
    return m && m.index !== undefined ? b.slice(0, m.index) : b;
  });

  // 패턴으로 못 찾으면 PASSAGE TEXT 섹션을 직접 찾기
  if (blocks.length === 0) {
    const passageTextMatches = [...analysis.matchAll(/PASSAGE TEXT\**\s*:?\s*([\s\S]*?)(?=\n\s*\*{0,2}(?:CHOICES)\b|={3,}|#{2,}|$)/gi)];
    const choicesMatches = [...analysis.matchAll(/CHOICES\**\s*:?\s*([\s\S]*?)(?=\n\s*\*{0,2}(?:UNDERLINED|GIVEN)\b|={3,}|#{2,}|$)/gi)];
    for (let i = 0; i < passageTextMatches.length; i++) {
      const rawText = passageTextMatches[i][1].trim();
      const choicesRaw = choicesMatches[i]?.[1] || '';
      const choices = splitChoices(choicesRaw);
      if (rawText) {
        passages.push({ questionNumber: null, questionType: '', text: rawText, choices, underlinedText: '', givenSentence: '' });
      }
    }
    return passages;
  }

  for (const block of blocks) {
    // 헤더에서 문제번호, 유형 추출
    const header = block.match(/^([^\n]{0,80})/)?.[1] || '';
    // "23번" 처럼 숫자 뒤에 "번"이 붙은 실제 문제번호만 추출 (연도 "2024" 등의 앞 두 자리 오인식 방지)
    const qNumMatch = header.match(/(\d{1,3})\s*번/) || header.match(/^\s*(?:Problem|No\.?|Q\.?)?\s*(\d{1,3})\s*[—\-–]/i);
    const qNum = qNumMatch ? parseInt(qNumMatch[1]) : null;
    const qTypeMatch = header.match(/[—\-–]\s*(.+)/);
    let qType = qTypeMatch ? cleanPlaceholder(qTypeMatch[1].replace(/={1,}/g, '')) : '';

    // PASSAGE TEXT 섹션 추출 — 라벨 뒤 콜론 유무와 무관하게, 라벨 직후부터 다음 섹션 전까지 캡처
    // (콜론을 찾아 헤매는 방식은 콜론이 없으면 블록 뒤쪽 엉뚱한 콜론까지 건너뛰어버림)
    const textMatch = block.match(/PASSAGE TEXT\**\s*(?:\([^)\n]*\))?\s*:?\s*([\s\S]*?)(?=\n\s*\*{0,2}(?:CHOICES|FOOTNOTES|UNDERLINED TEXT|GIVEN SENTENCE)\b|={3,}|#{2,}|$)/i);
    let rawText = textMatch ? textMatch[1].trim() : '';

    // 라벨 없이 헤더 줄 바로 다음에 본문이 이어지는 경우 폴백 (모델이 "PASSAGE TEXT:" 라벨을 생략할 때)
    if (!rawText) {
      const bodyMatch = block.match(/\n([\s\S]*?)(?=CHOICES|UNDERLINED TEXT|GIVEN SENTENCE|={3,}|#{2,}|$)/i);
      rawText = bodyMatch ? bodyMatch[1].trim() : '';
    }
    // 모델이 지문을 마크다운 코드블록(```)으로 감싼 경우 펜스 제거
    rawText = rawText.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```\s*$/, '').trim();
    // 프롬프트의 라벨 안내문 "(copy EXACTLY, do NOT change anything):"이 본문 앞에 남은 경우 제거
    rawText = rawText.replace(/^\(\s*copy EXACTLY[^)]*\)\s*:?\s*/i, '').trim();

    // CHOICES 섹션 추출
    const choicesMatch = block.match(/CHOICES\**\s*:?\s*([\s\S]*?)(?=\n\s*\*{0,2}(?:FOOTNOTES|UNDERLINED TEXT|GIVEN SENTENCE)\b|={3,}|#{2,}|$)/i);
    const choicesRaw = choicesMatch ? cleanPlaceholder(choicesMatch[1]) : '';
    const choices = splitChoices(choicesRaw);

    // UNDERLINED TEXT 추출
    const underlinedMatch = block.match(/UNDERLINED TEXT\**\s*[:\-–—]?\s*([^\n]*)/i);
    let underlinedText = underlinedMatch ? cleanPlaceholder(underlinedMatch[1].replace(/^\[|\]$/g, '')) : '';

    // GIVEN SENTENCE 추출 (문장삽입)
    const givenMatch = block.match(/GIVEN SENTENCE\**\s*[:\-–—]?\s*([^\n]*)/i);
    const givenSentence = givenMatch ? cleanPlaceholder(givenMatch[1].replace(/^\[|\]$/g, '')) : '';

    // 발문(QUESTION STEM) — 정규수업용 지문 슬라이드에 원문 그대로 표시
    const stemMatch = block.match(/QUESTION STEM\**\s*[:\-–—]?\s*([^\n]*)/i);
    const rawStem = stemMatch ? cleanPlaceholder(stemMatch[1].replace(/^\[|\]$/g, '').replace(/^"|"$/g, '')) : '';
    qType = inferQuestionType(qNum, qType, rawStem, rawText);
    rawText = restoreBlank(rawText, qType);
    const stem = fixStem(rawStem, qType);
    const blankNote = !/빈칸/.test(qType) ? undefined : /BLANK INFERRED: yes/.test(block) ? 'inferred' as const : /_{2,}/.test(rawText) ? undefined : 'missing' as const;

    // 함의: 모델이 밑줄 표현을 빠뜨려도 발문("밑줄 친 …가 다음 글에서")에 적혀 있으면 거기서 읽는다
    if (!underlinedText && /함의|함축/.test(qType)) {
      const inStem = rawStem.match(/밑줄\s*친\s+(.+?)(?:이|가)\s*(?:다음\s*글|의미)/)?.[1]?.replace(/^["“'‘]|["”'’]$/g, '').trim() ?? '';
      const loose = (v: string) => v.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
      const at = inStem.length > 2 ? loose(rawText).indexOf(loose(inStem)) : -1;
      if (at >= 0) underlinedText = rawText.slice(at, at + inStem.length);
    }

    // 각주(FOOTNOTES) — "*verbatim: 글자 그대로" 같은 지문 아래 주석
    const footMatch = block.match(/FOOTNOTES\**\s*:?\s*([\s\S]*?)(?=\n\s*\*{0,2}(?:UNDERLINED TEXT|GIVEN SENTENCE|CHOICES)\b|={3,}|#{2,}|$)/i);
    const footnotes = footMatch
      ? footMatch[1].split('\n').map(l => cleanPlaceholder(l.replace(/^[-•]\s*/, ''))).filter(Boolean)
      : [];

    // 모델이 각주를 지문 본문 끝에 붙여 넣은 경우 분리
    const textLines = rawText.split('\n');
    while (textLines.length > 1 && /^\s*\*{1,3}\s*[A-Za-z][\w\s'-]*\s*[:：]/.test(textLines[textLines.length - 1])) {
      footnotes.unshift(textLines.pop()!.trim());
    }
    rawText = textLines.join('\n').trim();

    if (rawText) {
      passages.push({ questionNumber: qNum, questionType: qType, text: rawText, choices, underlinedText, givenSentence, stem, footnotes, blankNote });
    }
  }
  return passages;
}

export async function generateSlides(
  analysis: string,
  files: { type: 'image' | 'pdf'; base64: string; mediaType: string }[],
  contiType: string = '정규수업용'
): Promise<SlideItem[]> {
  // ── 내신대비용: 지문 텍스트만 추출, 문제유형/선택지 없음 ──
  if (contiType === '내신대비용') {
    return generateNaeshinSlides(analysis, files);
  }

  // ── 정규수업용: 분석 텍스트에서 지문 장만 만든다 (앞부분 세 장은 lib/lecture.ts) ──
  const parsedPassages = parsePassagesFromAnalysis(analysis);

  // ── 슬라이드 조립 (AI 없이) ──
  let idx = 0;
  const mk = (type: SlideItem['type'], data: any): SlideItem => ({
    id: `slide-${idx}`, projectId: '', order: ++idx, type, layout: 'title-content', data, approved: false,
  });

  const slides: SlideItem[] = [];
  for (const p of parsedPassages) {
    const qLabel = p.questionNumber ? `${p.questionNumber}번` : 'PASSAGE';
    const typeLabel = p.questionType ? ` — ${p.questionType}` : '';
    // 문장삽입: givenSentence를 underlinedText로
    const underlined = p.givenSentence || p.underlinedText;
    slides.push(mk('passage', {
      title: `${qLabel}${typeLabel}`,
      passage: { text: p.text, questionNumber: p.questionNumber, questionType: p.questionType, underlinedText: underlined, stem: p.stem || undefined, footnotes: p.footnotes?.length ? p.footnotes : undefined, blankNote: p.blankNote },
      choices: p.choices,
    }));
  }

  // 파싱된 지문이 없으면 에러
  if (parsedPassages.length === 0) {
    throw new Error('지문을 찾을 수 없습니다. 분석을 다시 시도해주세요.');
  }

  return slides;
}


/** 회의 메모 파일(이미지/PDF)을 순수 텍스트로 변환 — record 단계에서 rawNotes에 저장할 텍스트를 만든다 */
export async function extractRawTextFromFiles(
  files: { type: 'image' | 'pdf'; base64: string; mediaType: string }[]
): Promise<string> {
  const imageFiles = files.filter((f) => f.type === 'image');
  const pdfFiles = files.filter((f) => f.type === 'pdf');
  const parts: string[] = [];

  if (pdfFiles.length > 0) {
    for (const f of pdfFiles) {
      try {
        const t = await extractPdfText(f.base64);
        if (t.trim()) parts.push(t.trim());
      } catch (e) {
        console.error('extractPdfText failed:', e);
      }
    }
  }

  if (imageFiles.length > 0) {
    const visionText = await groqVision(
      imageFiles.slice(0, 6),
      '이 이미지는 영어과 회의 메모입니다. 손글씨나 화이트보드 내용을 그대로 텍스트로 옮겨 적어주세요.',
      '너는 회의 메모 이미지를 정확히 텍스트로 옮기는 전문가다. 요약하지 말고 보이는 내용을 그대로 옮겨라.'
    );
    if (visionText.trim()) parts.push(visionText.trim());
  }

  return parts.join('\n\n');
}

/** 회의 원본 메모(텍스트) → 안건/논의/결정/실행항목으로 구조화된 MinutesItem[] 생성 */
export async function generateMeetingMinutesItems(rawNotes: string): Promise<MinutesItem[]> {
  const sourceText = rawNotes || '';
  if (!sourceText.trim()) throw new Error('회의 메모 내용이 없습니다.');

  const prompt = `다음은 영어과 회의에서 작성된 원본 메모다. 이를 정리된 회의록 항목으로 구조화하라.

원본 메모:
${sourceText.slice(0, 6000)}

RULES:
- 안건(agendaItems)은 메모에서 다뤄진 논의 주제를 짧은 제목 형태로 추출.
- 각 논의(discussions)는 대응하는 안건 제목(agenda)과 실제 논의된 내용(content, 한국어 문장)으로 구성.
- 결정사항(decisions)은 실제로 합의/결정된 내용만 포함 (단순 의견 제시는 제외).
- 실행항목(actionItems)은 "누가 무엇을 언제까지" 형태로 추출 가능한 것만 포함. 담당자(owner)나 기한(dueDate)이 메모에 없으면 빈 문자열로 둔다.
- 메모에 없는 내용을 지어내지 않는다.

Return ONLY this JSON (no markdown):
{
  "agendaItems": ["안건 제목 1", "안건 제목 2"],
  "discussions": [{ "agenda": "안건 제목 1", "content": "논의 내용" }],
  "decisions": ["결정사항 1", "결정사항 2"],
  "actionItems": [{ "task": "할 일", "owner": "담당자", "dueDate": "기한" }]
}`;

  const text = await groqChat(
    [{ role: 'user', content: prompt }],
    4000,
    '너는 한국 영어과 회의 메모를 정리하는 어시스턴트다. Return ONLY valid JSON, no markdown.',
    undefined,
    [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
  );

  let jsonStr = text;
  const cb = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (cb) jsonStr = cb[1];
  else { const i = text.indexOf('{'); if (i >= 0) jsonStr = text.slice(i); }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    try {
      let s = jsonStr.replace(/,\s*$/, '');
      let b = 0, br = 0, inStr = false, esc = false;
      for (const c of s) {
        if (esc) { esc = false; continue; }
        if (c === '\\' && inStr) { esc = true; continue; }
        if (c === '"') { inStr = !inStr; continue; }
        if (!inStr) { if (c === '{') b++; else if (c === '}') b--; else if (c === '[') br++; else if (c === ']') br--; }
      }
      for (let i = 0; i < br; i++) s += ']';
      for (let i = 0; i < b; i++) s += '}';
      parsed = JSON.parse(s);
    } catch {
      throw new Error('회의록 생성 실패: JSON 파싱 오류');
    }
  }

  const items: MinutesItem[] = [];
  let order = 0;

  for (const a of parsed.agendaItems || []) {
    items.push({ id: `agenda-${order}`, meetingId: '', order: order++, type: 'agenda', data: { title: String(a) }, done: false });
  }
  for (const d of parsed.discussions || []) {
    items.push({ id: `discussion-${order}`, meetingId: '', order: order++, type: 'discussion', data: { title: String(d?.agenda || ''), content: String(d?.content || '') }, done: false });
  }
  for (const d of parsed.decisions || []) {
    items.push({ id: `decision-${order}`, meetingId: '', order: order++, type: 'decision', data: { content: String(d) }, done: false });
  }
  for (const a of parsed.actionItems || []) {
    items.push({ id: `action-${order}`, meetingId: '', order: order++, type: 'action-item', data: { task: String(a?.task || ''), owner: String(a?.owner || ''), dueDate: String(a?.dueDate || '') }, done: false });
  }

  if (items.length === 0) throw new Error('회의록 항목을 추출하지 못했습니다.');

  return items;
}

/** 지문 1개에 대한 어휘 + OX 퀴즈/답 슬라이드 생성 */
export async function generateReadingActivitySlide(
  passageText: string,
  passageTitle: string,
  passageIndex: number,
  isNaeshin: boolean = false
): Promise<SlideItem> {
  const prompt = isNaeshin
    ? `Based on this English passage, create 6 sequential reading-comprehension short-answer(서술형) questions in KOREAN for 내신(exam-prep) students, with a model answer for each.

PASSAGE:
${passageText}

Return ONLY this JSON (no markdown, no extra text):
{
  "subQuestions": [
    "질문 1 (한국어, ~는가?로 끝나는 의문문)",
    "질문 2", "질문 3", "질문 4", "질문 5", "질문 6"
  ],
  "answers": [
    "질문 1에 대한 모범 답안 (지문 내용을 근거로 한 완전한 한국어 문장)",
    "질문 2 답안", "질문 3 답안", "질문 4 답안", "질문 5 답안", "질문 6 답안"
  ]
}

CRITICAL RULES (예시: "1. 사람들은 과학을 일반적으로 누구를 위한 영역이라고 생각하는가?" 같은 스타일):
- Write ALL questions and answers in 한국어 (Korean) ONLY
- Do NOT use any Cyrillic, Russian, or other non-Korean/non-English characters
- 정확히 6개의 질문과 6개의 답안을 순서대로 1:1 대응시킬 것 (subQuestions[i]의 답이 answers[i])
- 질문은 지문의 서술 순서를 따라가며(처음→끝) 지문에 명시적으로 서술된 내용을 이해했는지 확인하는 것이어야 한다 — 추론/유추가 필요한 질문은 절대 금지.
- 지문에 등장하는 이름·용어·숫자 등을 단순히 "찾아 쓰시오/나열하시오" 하는 디테일한 암기·나열형 질문은 절대 금지 (예: "지문에 나온 인물의 이름을 모두 쓰시오"). 이런 질문은 관련성이 낮고 컴플레인 요소가 된다.
- 각 질문은 "누가/무엇을/왜/어떻게/무엇이" 등 5W1H 의문형으로, 지문의 한 부분(사건·이유·과정·수치 등)에 대응시킬 것.
- 답안은 지문 내용을 바탕으로 한 완전한 한국어 문장 1개로 작성 (해당 지문 부분을 자연스럽게 풀어쓴 것).`
    : `Based on this English passage, create 3 discussion questions in KOREAN (한국어) only.

PASSAGE:
${passageText}

Return ONLY this JSON (no markdown, no extra text):
{
  "mainQuestion": "여기에 한국어 질문 (~봅시다! 또는 ~해보세요! 로 끝낼 것)",
  "subQuestions": [
    "여기에 한국어 세부 질문 1",
    "여기에 한국어 세부 질문 2"
  ]
}

CRITICAL RULES:
- Write ALL questions in 한국어 (Korean) ONLY
- Do NOT use any Cyrillic, Russian, or other non-Korean/non-English characters
- mainQuestion: open-ended, ends with "~봅시다!" or "~해보세요!"
- subQuestions: exactly 2, based on specific content in the passage
- Keep questions short and clear`;

  let text = '';
  try {
    text = await groqChat(
      [{ role: 'user', content: prompt }],
      isNaeshin ? 1200 : 500,
      'You write questions in Korean (한국어) only. Return ONLY valid JSON. No markdown. Never use Cyrillic characters.',
      undefined,
      [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
    );
  } catch (e) {
    console.error('generateReadingActivitySlide failed:', e);
  }
  const m = text.match(/\{[\s\S]*\}/);
  let parsed: any = {};
  try { parsed = JSON.parse(m?.[0] ?? '{}'); } catch { /* fallback */ }

  const data: SlideData = isNaeshin
    ? {
        title: `독해 문제 — Passage ${passageIndex}`,
        subQuestions: parsed.subQuestions?.length ? parsed.subQuestions : ['지문의 핵심 내용을 설명하시오.'],
        answers: parsed.answers?.length ? parsed.answers : ['지문 내용을 참고하여 답하시오.'],
      }
    : {
        title: `독해 활동 — Passage ${passageIndex}`,
        mainQuestion: parsed.mainQuestion || '지문의 핵심 내용을 설명해 봅시다!',
        subQuestions: parsed.subQuestions?.length ? parsed.subQuestions : ['지문에서 중요한 내용은?', '이 지문의 핵심 주제는?'],
      };

  return {
    id: `reading-activity-${passageIndex}`,
    projectId: '',
    order: 0,
    type: 'reading-activity',
    layout: 'title-content',
    data,
    approved: false,
  };
}

// ── 지문을 문장 단위로 분할 (약어/소수점의 마침표는 문장 경계로 오인하지 않음) ──
const SENTENCE_ABBREVS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'etc', 'eg', 'ie', 'us', 'uk', 'no', 'inc', 'jr', 'sr', 'ph', 'd',
]);

function splitSentences(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim();
  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c !== '.' && c !== '!' && c !== '?') continue;

    // 소수점(숫자.숫자)은 문장 경계가 아님
    if (c === '.' && /\d/.test(t[i - 1] || '') && /\d/.test(t[i + 1] || '')) continue;

    // 직전 단어가 약어 목록에 있으면 문장 경계가 아님
    if (c === '.') {
      const precedingWord = t.slice(0, i).match(/([A-Za-z]+)$/)?.[1] || '';
      if (SENTENCE_ABBREVS.has(precedingWord.toLowerCase())) continue;
    }

    // 마침표 뒤가 닫는 따옴표/공백을 건너뛰고 대문자나 문장 끝이면 문장 경계로 인정
    let j = i + 1;
    while (j < t.length && /[\s"'”’]/.test(t[j])) j++;
    const nextChar = t[j];
    if (j >= t.length || /[A-Z"'“‘]/.test(nextChar)) {
      sentences.push(t.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
  const rest = t.slice(start).trim();
  if (rest) sentences.push(rest);

  return sentences.filter((s) => s.length > 0);
}

/**
 * 지문 1개를 "한 줄 영어" 방식으로 문장 단위 슬라이드 + 문장 전환마다 꼬리질문 슬라이드로 변환한다.
 * AI 호출 없이 결정적으로 문장을 분할하고, 꼬리질문은 정답을 알려주지 않는 고정 템플릿 문구를 사용한다
 * (연결어/지시어를 학생이 스스로 찾게 하는 방식 — [[project-jungyoul-academy-ibl]] 한 줄 영어 포맷 참고).
 */
export function generateLineEnglishSlides(
  passageText: string,
  passageTitle: string,
  passageIndex: number
): SlideItem[] {
  const sentences = splitSentences(passageText).map((text, i) => ({ number: i + 1, text }));
  if (sentences.length < 2) return [];

  const suffix = passageIndex > 0 ? ` — Passage ${passageIndex}` : '';
  const total = sentences.length - 1;
  const slides: SlideItem[] = [];

  slides.push({
    id: `line-english-${passageIndex}`,
    projectId: '',
    order: 0,
    type: 'line-english',
    layout: 'title-content',
    data: { title: `한 줄 영어${suffix}`, lineEnglishSentences: sentences },
    approved: false,
  });

  for (let i = 0; i < total; i++) {
    const prev = sentences[i];
    const next = sentences[i + 1];
    slides.push({
      id: `line-english-tail-${passageIndex}-${i + 1}`,
      projectId: '',
      order: 0,
      type: 'line-english-tail',
      layout: 'title-content',
      data: {
        title: `한 줄 영어 · 꼬리질문${suffix}`,
        lineEnglishPair: {
          prevNumber: prev.number,
          prevText: prev.text,
          nextNumber: next.number,
          nextText: next.text,
          index: i + 1,
          total,
        },
      },
      approved: false,
    });
  }

  return slides;
}

export async function generateVocabAndOXSlides(
  passageText: string,
  passageTitle: string,
  passageIndex: number
): Promise<SlideItem[]> {
  const suffix = `— Passage ${passageIndex}`;
  const prompt = `You are creating vocabulary and comprehension quiz slides for a Korean English class.

PASSAGE (${passageTitle}):
${passageText}

Return ONLY valid JSON (no markdown):
{
  "vocabulary": [
    { "word": "word", "meaning": "한국어뜻", "example": "English example sentence" }
  ],
  "oxQuestions": [
    { "number": 1, "statement": "한국어 문장", "answer": "O", "explanation": "한국어 해설" }
  ]
}

RULES:
- vocabulary: EXACTLY 12 words — nouns, verbs, adjectives, collocations from the passage — meaning in KOREAN, example in ENGLISH
- oxQuestions: EXACTLY 5 questions in Korean — based on passage content — mix O and X answers — include explanation for each`;

  let text = '';
  try {
    text = await groqChat(
      [{ role: 'user', content: prompt }],
      3000,
      'You are a Korean English teacher assistant. Return ONLY valid JSON. No markdown, no extra text.',
      undefined,
      [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
    );
  } catch (e) {
    console.error('generateVocabAndOXSlides failed:', e);
    return [];
  }
  let jsonStr = text;
  const cb = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (cb) jsonStr = cb[1];
  else { const m = text.match(/\{[\s\S]*\}/); if (m) jsonStr = m[0]; }

  let vocabData: any = {};
  try { vocabData = JSON.parse(jsonStr); } catch {
    console.error('generateVocabAndOXSlides: JSON parse failed, raw text:', text.slice(0, 500));
    return [];
  }

  const vocabulary = vocabData.vocabulary || [];
  const oxQuestions = vocabData.oxQuestions || [];
  if (vocabulary.length === 0 && oxQuestions.length === 0) return [];

  const slides: SlideItem[] = [];

  if (vocabulary.length > 0) {
    slides.push({
      id: `vocabulary-${passageIndex}`,
      projectId: '',
      order: 0,
      type: 'vocabulary',
      layout: 'title-content',
      data: { title: `주요 어휘 ${suffix}`, vocabulary },
      approved: false,
    });
  }

  if (oxQuestions.length > 0) {
    const quizQuestions = oxQuestions.map(({ answer: _a, explanation: _e, ...q }: any) => q);
    slides.push({
      id: `ox-quiz-${passageIndex}`,
      projectId: '',
      order: 0,
      type: 'ox-quiz',
      layout: 'title-content',
      data: { title: `내용 확인 (O/X) ${suffix}`, oxQuestions: quizQuestions },
      approved: false,
    });
    slides.push({
      id: `ox-answer-${passageIndex}`,
      projectId: '',
      order: 0,
      type: 'ox-answer',
      layout: 'title-content',
      data: { title: `정답 확인 ${suffix}`, oxQuestions },
      approved: false,
    });
  }

  return slides;
}

/** 지문 1개에 대한 어법 퀴즈 슬라이드 생성 (grammar-quiz + grammar-answer) */
export async function generateGrammarSlides(
  passageText: string,
  passageTitle: string,
  passageIndex: number,
  isNaeshin: boolean = false
): Promise<SlideItem[]> {
  const count = isNaeshin ? 4 : 5;
  const prompt = `You are an English grammar quiz creator for Korean high school students.

Based on the following reading passage, create a grammar quiz with EXACTLY ${count} questions.
Each question must pick a REAL sentence from this passage and replace one word/phrase with two options.

PASSAGE (${passageTitle}):
${passageText}

Return ONLY valid JSON (no markdown):
{
  "grammarQuestions": [
    { "number": 1, "sentence": "The student (who / whom) I recommended won the prize.", "optionA": "who", "optionB": "whom", "grammarType": "관계대명사", "answer": "A", "explanation": "주격 관계대명사 who가 맞다. whom은 목적격으로 앞에 전치사나 뒤에 완전한 절이 필요하다." },
    { "number": 2, "sentence": "It was the teacher (that / what) changed his life.", "optionA": "that", "optionB": "what", "grammarType": "강조구문", "answer": "A", "explanation": "It is/was ~ that 강조구문. what은 선행사 없는 명사절 접속사이므로 불가." },
    { "number": 3, "sentence": "The results (suggested / were suggested) a new approach.", "optionA": "suggested", "optionB": "were suggested", "grammarType": "능동/수동", "answer": "A", "explanation": "주어 'The results'가 행위의 주체이므로 능동태 suggested가 맞다." }
  ]
}

RULES:
- Exactly ${count} questions total
- Each sentence MUST be a real sentence from the passage above (copy it exactly, only changing the tested word/phrase into "(optionA / optionB)")
- "sentence": full sentence with the two choices as "(optionA / optionB)"
- "answer": "A" or "B" (which option is grammatically correct)
- "grammarType": Korean grammar point name (use the exact names from the ALLOWED list below)
- "explanation": ONE concise Korean sentence (under 60 characters) focusing on the grammatical structure/rule, NOT about meaning — do not write multi-sentence explanations

ALLOWED grammar topics — pick ${count} DIFFERENT topics from this list, do NOT repeat the same topic twice:
1. 관계대명사/관계부사 — who/whom/which/that/where/when, including 계속적 용법 (which vs that)
2. 능동/수동 — active vs passive voice, including passive in participial phrases
3. 분사/분사구문 — present participle (V-ing) vs past participle (p.p.), including absolute constructions
4. 명사절접속사 — what vs that, if vs whether
5. 가주어/진주어 — It ~ to/that constructions
6. 가목적어/진목적어 — make it possible to / find it difficult to
7. 목적보어-5형식 — make/let/have him (do / to do / doing)
8. to부정사vs동명사 — remember to do vs remember doing, stop to do vs stop doing
9. 보어자리형용사vs부사 — look (careful / carefully), feel (good / well)
10. 부정어도치 — Never / Seldom / Not only ... (do+S+V vs S+V)
11. 전치사+관계대명사 — the reason (for which / which) / the way (in which / how) — NOT just choosing between two prepositions
12. 접속사vs관계사 — (although / despite), (because / because of), (while / during)
13. 강조구문 — It is/was ~ that/who (강조구문 vs 명사절)
14. 병렬구조 — (to V / V-ing) in parallel structures, matching conjunctions
15. 부사절접속사 — when/while/since/as/because/although/unless/once

=== STRICTLY FORBIDDEN — these will make the quiz WRONG, DO NOT USE ===

❌ TENSE questions (ALL forms forbidden):
   - simple past vs simple present: (changed / changes)
   - past vs present perfect: (liked / had liked)  ← THIS IS FORBIDDEN
   - simple vs progressive: (want / are wanting)   ← THIS IS FORBIDDEN
   - passive simple vs passive progressive: (is measured / is being measured) ← BOTH ARE PASSIVE = this is a tense question = FORBIDDEN
   - any selection where BOTH options are the same verb but different tenses or aspects

❌ 능동/수동 문제 제작 규칙 (CRITICAL):
   - 능동/수동 문제는 반드시 한 쪽은 능동(active), 다른 한 쪽은 수동(passive)이어야 함
   - 두 선택지 모두 수동이면 → 시제 문제이므로 절대 금지
   - 두 선택지 모두 능동이면 → 다른 유형으로 분류할 것
   - 올바른 예: (suggested / were suggested), (trained / were trained), (associates / is associated)

❌ PREPOSITION-only questions (forbidden even if labelled differently):
   - (in / at), (by / of), (for / with), (on / in) etc. — two plain prepositions
   - 전치사+관계대명사 means FULL prepositional relative clause structure, NOT just picking between two prepositions

❌ Modal verbs — forbidden in ALL forms:
   - choosing between two modals: (should / must), (can / could), (would / will)
   - the verb form AFTER a modal: (should go / should goes)
   - negative contraction choice: (do not / don't)

❌ 보어 자리에 to부정사 vs 동명사: (My goal is to succeed / succeeding) — this specific subject-complement pattern is forbidden even though to부정사vs동명사 is otherwise an allowed topic (e.g., remember to do / remember doing is still fine).

❌ Subject-verb agreement alone: (is / are), (has / have) as the only difference — and even when combined with another topic, do not repeat 수일치 as the dominant pattern across the 5 questions.

❌ be-verb selection: (is / was / are / were)

❌ Comparison: (more ~ than / as ~ as), comparative/superlative forms

❌ Pronoun case: (he / him), (we / us), (who / whom) ONLY when testing accusative vs nominative case without relative clause context

❌ Relative clause omission: whether a relative pronoun can be omitted

❌ Word order / punctuation

❌ Both options are grammatically correct

❌ VOCABULARY substitution disguised as grammar (CRITICAL):
   - optionA and optionB must be two GRAMMATICAL FORMS of the SAME underlying word/structure tied to one ALLOWED topic above (e.g., who/whom, suggested/were suggested, to go/going) — NEVER two different words with different meanings/lemmas.
   - FORBIDDEN examples: (time / day), (Today / Tomorrow), (happy / sad), (big / large) — these are vocabulary/collocation choices, not grammar, no matter what grammarType label you put on them.
   - Test before writing: if a native speaker would pick the answer based on MEANING or collocation (not grammatical form), this is forbidden — discard it and pick a different sentence.
   - The sentence must actually contain the grammatical trigger for the chosen topic (e.g., 부정어도치 requires an actual negative adverb like Never/Seldom/Not only at the front — don't label an unrelated word-choice sentence as 부정어도치 just because no other topic fits).

BEFORE writing each question, ask yourself:
"Am I testing a TENSE difference? Am I choosing between two plain prepositions? Am I testing a modal verb? Are optionA/optionB actually two DIFFERENT WORDS with different meanings rather than two forms of the same grammar point?"
If YES to any → SKIP that sentence and find a different one.`;


  let text = '';
  try {
    text = await groqChat(
      [{ role: 'user', content: prompt }],
      4500,
      'You are an English grammar quiz creator. Return ONLY valid JSON. No markdown, no extra text.',
      undefined,
      [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
    );
  } catch (e) {
    console.error('generateGrammarSlides failed:', e);
    return [];
  }
  let jsonStr = text;
  const codeBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlock) jsonStr = codeBlock[1];
  else {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) jsonStr = m[0];
  }

  let grammarQuestions: any[] = [];
  try {
    const parsed = JSON.parse(jsonStr);
    grammarQuestions = parsed.grammarQuestions || [];
  } catch {
    console.error('generateGrammarSlides: JSON parse failed, raw text:', text.slice(0, 500));
    return []; // 파싱 실패 시 해당 지문 grammar만 생략
  }

  if (grammarQuestions.length === 0) return [];

  const suffix = passageIndex > 0 ? ` — Passage ${passageIndex}` : '';

  const quizSlide: SlideItem = {
    id: `grammar-quiz-${passageIndex}`,
    projectId: '',
    order: 0,
    type: 'grammar-quiz',
    layout: 'title-content',
    data: { title: `어법 퀴즈${suffix}`, grammarQuestions },
    approved: false,
  };

  const answerSlide: SlideItem = {
    id: `grammar-answer-${passageIndex}`,
    projectId: '',
    order: 0,
    type: 'grammar-answer',
    layout: 'title-content',
    data: { title: `어법 퀴즈 — 정답 확인${suffix}`, grammarQuestions },
    approved: false,
  };

  return [quizSlide, answerSlide];
}

/**
 * 어법성판단(①②③④⑤ 밑줄 오류찾기) 지문의 각 밑줄 항목에 대해
 * 구조 규칙 기반 "꼬리질문" 체인을 생성한다 (Lecture Note 형식).
 * 절대 해석/문맥 의미로 판단시키지 않고, 품사·목적어 유무·수일치·병렬구조 등
 * 재현 가능한 구조 규칙 단계로만 판단하도록 설계한다.
 */
export async function generateGrammarChainSlide(
  passageText: string,
  passageTitle: string,
  passageIndex: number
): Promise<SlideItem | null> {
  const prompt = `당신은 한국 고등학생을 위한 영어 어법(문법) 강사입니다.
아래는 ①②③④⑤ (또는 (1)(2)(3)(4)(5)) 로 표시된 5개의 밑줄 어법 오류찾기 지문입니다.

지문:
${passageText}

각 밑줄 항목(①~⑤, 순서대로)에 대해, 학생이 "해석/문맥상 뜻"이 아니라 오직 구조 규칙(품사, 목적어 유무, 절의 완전/불완전, 수일치, 능동/수동, 병렬구조, to부정사 vs 동명사 등)만 기계적으로 따라가며 스스로 판단할 수 있도록, 단계별 "꼬리질문" 체인을 만드세요.

각 단계 질문은 짧고 명확한 Yes/No 또는 단답형 질문이어야 하며, 마지막 단계에서 결론(적절/부적절)이 자연스럽게 나와야 합니다. 정확히 하나의 항목만 어법상 틀려야 합니다 (correct: false).

각 항목의 steps는 2~3개, 반드시 구조 규칙 확인 질문만 사용하고 "문맥상 뜻이 무엇인가"류의 의미 해석 질문은 절대 포함하지 마세요 (단, 단어 자체의 품사/뜻을 짧게 확인하는 것은 허용).

**중요 (대칭성, 정답 비노출):** correct:true 항목과 correct:false 항목의 steps는 형식·단계 수·질문 스타일이 서로 구별되지 않도록 대칭적으로 작성하세요. 즉, 모든 항목이 동일하게 "구조 확인 → 구조 확인 → (필요시) 일치 여부 확인" 흐름의 중립적인 Yes/No·단답형 질문만 사용해야 합니다. correct:false 항목이라고 해서 마지막 단계에 "올바른 형태는 무엇인가?", "정답은?" 같은 개방형 질문을 넣어 정답을 암시하지 마세요 — 오답 항목도 다른 항목과 완전히 같은 톤·같은 단계 수(2~3개)의 구조 확인형 질문으로만 구성해서, steps만 보고는 어느 항목이 오답인지 알 수 없어야 합니다.

각 항목을 판정할 때 아래 구조 규칙 체크리스트 중 해당하는 것을 사용하세요:
- 관계대명사 that/which/who vs 접속사 that vs 관계대명사 what: 뒤 절이 완전한 절(주어+동사+목적어/보어 모두 있음)이면 반드시 접속사 that(또는 완전한 명사절), 불완전한 절(하나가 빠짐)이면 관계대명사 that/which/who 또는 what. "what"은 반드시 선행사가 없고 뒤 절이 불완전해야만 쓸 수 있다 — 뒤 절이 완전하면 what은 틀림.
- 능동/수동: 그 동사 뒤에 목적어(명사)가 있으면 능동(V-ing/원형), 없으면 수동(p.p./be p.p.)
- 준동사 vs 정동사: 접속사·관계사 없이 절이 이어지면 반드시 정동사(본동사) 필요. 준동사(V-ing, p.p., to V)는 본동사 자리에 올 수 없다.
- remember/forget/stop + to V (미래에 할 일) vs + V-ing (과거에 한 일의 기억) — 문맥이 과거 회상이면 V-ing가 맞고, 앞으로 할 일이면 to V가 맞다. 이는 구조(시제/문맥의 시점) 규칙이지 어휘 의미 문제가 아니다.
- 주어-동사 수일치: 진짜 주어(수식어/삽입구 제외)를 찾아 단복수 확인
- 병렬구조: and/or/but으로 연결된 두 요소가 같은 문법 형태(둘 다 to V, 둘 다 V-ing 등)인지 확인
- 형용사 vs 부사: 보어 자리(감각동사/be동사 뒤)면 형용사, 동사/형용사 수식이면 부사
- 대동사(do/does/did vs be동사): 앞 문장의 "동작 동사구"를 대신 받을 때는 do/does/did를 쓴다. be동사는 앞의 be동사(상태)만 대신할 수 있고, 동작 동사구를 대신할 수 없다.

먼저 ①~⑤ 각 항목을 하나씩 순서대로 분석하세요. 각 항목마다: (a) 위 체크리스트 중 어떤 규칙이 적용되는지, (b) 그 규칙에 따라 실제 문장 구조를 확인한 결과, (c) 적절한지 아닌지를 한국어로 짧게 서술하세요.

(c)를 쓰기 전에 반드시 확인하세요: (c)의 결론은 (b)에서 확인한 구조적 사실과 논리적으로 정확히 일치해야 합니다. 만약 (b)에서 "~해야 한다"고 확인한 형태가 실제 밑줄 표현과 일치한다면 반드시 "적절함"이고, 불일치한다면 "부적절함"입니다. (b)와 (c)가 모순되면 (c)를 (b) 기준으로 다시 쓰세요.

5개 항목을 모두 분석한 뒤, 정확히 하나의 오류를 최종 확정하세요.

분석이 끝나면 아래 구분선을 쓰고, 그 뒤에 최종 결과 JSON만 출력하세요 (구분선 앞의 분석 내용은 그대로 남겨도 됩니다):

===FINAL_JSON===
{
  "chainQuestions": [
    {
      "number": 1,
      "label": "밑줄 친 단어/구 그대로 (지문에서 정확히 복사)",
      "tag": "이 항목이 확인하는 문법 포인트 (예: 관계대명사·선행사 확인, 주어-동사 수일치, 병렬구조 등)",
      "steps": ["구조 규칙 확인 질문 1", "구조 규칙 확인 질문 2", "..."],
      "correct": true
    },
    {
      "number": 4,
      "label": "engaging",
      "tag": "문장의 본동사 확인 (핵심 오류)",
      "steps": ["이 문장에는 접속사·관계사 없이 이어지는 주절 동사 자리가 필요한가?", "engaging은 문장의 본동사가 될 수 있는 정동사인가, 준동사인가?", "주어의 수와 이 형태가 서로 맞는가?"],
      "correct": false,
      "fix": "engaging → engage"
    }
  ]
}

RULES:
- 정확히 5개 항목, number는 1~5
- label은 마커(①②③④⑤ 또는 (1)(2)(3)(4)(5)) 바로 뒤에 오는 밑줄 대상 단어 1~2개만 (전체 구/절 전체를 복사하지 말 것 — 예: "possessing", "be found", "eager", "collecting", "is so" 처럼 짧게)
- correct: false인 항목은 정확히 1개, 나머지 4개는 correct: true
- correct: false인 항목에는 반드시 "fix" 필드 포함 (형식: "틀린표현 → 올바른표현", label과 같은 짧은 단위로)
- steps는 한국어, 구조 규칙만 사용 (해석/문맥 의미 판단 절대 금지)`;

  let text = '';
  try {
    text = await groqChat(
      [{ role: 'user', content: prompt }],
      4000,
      'You are a Korean English grammar teacher. Think through each item step by step in Korean before committing to a final answer, then output the final result after the ===FINAL_JSON=== marker as instructed.',
      { temperature: 0.2 },
      [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
    );
  } catch (e) {
    console.error('generateGrammarChainSlide failed:', e);
    return null;
  }
  const afterMarker = text.split('===FINAL_JSON===').pop() || text;
  let jsonStr = afterMarker;
  const codeBlock = afterMarker.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlock) jsonStr = codeBlock[1];
  else {
    const m = afterMarker.match(/\{[\s\S]*\}/);
    if (m) jsonStr = m[0];
  }

  let chainQuestions: any[] = [];
  try {
    const parsed = JSON.parse(jsonStr);
    chainQuestions = parsed.chainQuestions || [];
  } catch {
    console.error('generateGrammarChainSlide: JSON parse failed, raw text:', text.slice(0, 500));
    return null;
  }

  if (chainQuestions.length === 0) return null;

  const suffix = passageIndex > 0 ? ` — Passage ${passageIndex}` : '';

  return {
    id: `grammar-chain-${passageIndex}`,
    projectId: '',
    order: 0,
    type: 'grammar-chain',
    layout: 'title-content',
    data: { title: `${passageTitle} — 꼬리질문 활동${suffix}`, chainQuestions },
    approved: false,
  };
}

// ── 정규수업용 Step 2 Interactive Act ──
// 정규반 지문은 문제 원형 그대로(발문·지문·각주·선택지) 보여 주고 "Step 1 풀어보기"를 한 뒤,
// "Step 2 Interactive Act"에서 독해는 해석·내용·숨은 의미 추론, 어법은 번호별 출제 의도를 묻는다.
export const isGrammarQuestionType = (questionType: string | undefined) =>
  /어법/.test(questionType || '') && !/어휘/.test(questionType || '');

export function parseJsonLoose(text: string): any | null {
  let jsonStr = text;
  const cb = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (cb) jsonStr = cb[1];
  else { const m = text.match(/\{[\s\S]*\}/); if (m) jsonStr = m[0]; }
  try { return JSON.parse(jsonStr); } catch { return null; }
}

// 지문에 실제로 들어 있는 구절만 표시에 쓴다 (모델이 살짝 바꿔 쓴 경우 버림)
export function exactIn(text: string, phrase: unknown): string {
  if (typeof phrase !== 'string') return '';
  const p = phrase.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (p.length < 3) return '';
  return text.includes(p) ? p : '';
}

// 앞말 받침에 맞는 조사 (영문·숫자로 끝나면 읽는 소리 대신 받침 없는 쪽으로)
export function josa(word: string, withBatchim: string, withoutBatchim: string): string {
  const last = word.trim().slice(-1);
  // 영어 낱말은 읽을 때의 끝소리로 고른다: that(댓)은, depending(디펜딩)을 / to foster(포스터)는, rely(릴라이)를
  if (/[A-Za-z]/.test(last)) {
    return /(ing|m|n|l|ck|k|t|p)$/i.test(word.trim()) ? withBatchim : withoutBatchim;
  }
  const code = last.charCodeAt(0) - 0xac00;
  if (code < 0 || code > 11171) return withoutBatchim;
  return code % 28 ? withBatchim : withoutBatchim;
}

// 지문에서 ①~⑤ 바로 뒤의 밑줄 낱말을 읽는다. "to"로 시작하면 다음 낱말까지(to repeat).
export function markedWordAfter(text: string, num: string): string {
  const circle = '①②③④⑤'[Number(num) - 1];
  if (!circle) return '';
  const i = text.indexOf(circle);
  if (i < 0) return '';
  const words = text.slice(i + 1).trim().split(/\s+/).map((w) => w.replace(/^[“"‘']+|[,.;:!?”"’')]+$/g, ''));
  if (!words[0] || !/[A-Za-z]/.test(words[0])) return '';
  return /^to$/i.test(words[0]) && words[1] ? `${words[0]} ${words[1]}` : words[0];
}

export async function generateInteractiveAct(
  passageText: string,
  questionType: string,
  choices: string[],
  passageIndex: number
): Promise<{ act: SlideItem; answer: SlideItem; marks: { dashedText?: string; highlightText?: string; glosses?: { word: string; meaning: string }[] } } | null> {
  const isGrammar = isGrammarQuestionType(questionType);
  const choiceText = choices.length ? `\nCHOICES:\n${choices.join('\n')}` : '';

  const prompt = isGrammar
    ? `한국 고등학생 정규반 영어 수업의 어법 문제 "Step 2 Interactive Act" 슬라이드를 만든다.

QUESTION TYPE: ${questionType}
PASSAGE (밑줄 번호 ①~⑤ 또는 (A)(B)(C) 네모 포함):
${passageText}${choiceText}

Return ONLY valid JSON:
{
  "answerChoice": "원래 문제의 정답 번호 (예: ④)",
  "items": [
    { "number": 2, "focus": "<그 번호가 묻는 문법 대상, 조사 없이 명사구로>", "answer": "<구조 규칙 설명> (맞음 또는 틀림 → 고친 형태)" }
  ]
}

RULES:
- items는 정확히 3개. 반드시 정답(틀린) 번호를 포함하고, 나머지는 학생이 헷갈리기 쉬운 번호로 고른다. 번호 순서대로 나열.
- number는 그 항목의 번호(숫자 1~5, (A)(B)(C) 네모면 "A"/"B"/"C").
- focus는 그 번호에 밑줄 친 형태를 겉모습 그대로 쓴 짧은 명사구다. 문법 용어(정답의 근거)를 미리 말하지 않는다. 학생이 "왜 이 형태지?"를 스스로 생각해야 하기 때문이다.
  좋은 예: "to 뒤에 동사원형", "which", "동사 is", "-ing 형태", "과거분사 warmed", "형용사 safe", "how"
  나쁜 예: "전치사 뒤 동명사", "주어와 동사의 수일치", "관계대명사 선택", "수동태" (답을 미리 알려 줌)
  조사·물음표 없이 쓰고, 다른 지문 예시를 베끼지 않는다.
- 정답(틀린 번호) 판단은 오직 구조 규칙으로 한다. 콤마 뒤 which(계속적 용법), 난이 형용사 + to부정사(easy for A to do), 간접의문문 주어의 수 등은 맞는 형태일 수 있으니 하나하나 확인한다.
- answer는 한국어 1~2문장. 해석·의미로 판단하지 말고 오직 구조 규칙(품사 자리, 주어-동사 수일치, 타동사+목적어 유무, 완전/불완전 문장, 병렬 등)으로 설명하고 끝에 (맞음) 또는 (틀림 → 고친 형태)를 붙인다.`
    : `한국 고등학생 정규반 영어 수업의 독해 문제 "Step 2 Interactive Act" 슬라이드를 만든다.

QUESTION TYPE: ${questionType}
PASSAGE:
${passageText}${choiceText}

Return ONLY valid JSON:
{
  "answerChoice": "원래 문제의 정답 번호 (예: ③)",
  "glosses": [ { "word": "anthropologists", "meaning": "인류학자" } ],
  "dashedText": "지문에서 그대로 복사한 구절",
  "dashedTranslation": "그 구절의 자연스러운 한국어 해석",
  "contentQuestion": "한국어 내용 질문",
  "contentAnswer": "본문 근거로 한 한국어 답",
  "highlightText": "지문에서 그대로 복사한 문장",
  "inferenceAnswer": "그 문장이 의도하는 숨은 의미 (한국어)"
}

RULES:
- glosses: 고1~2 학생이 모를 만한 핵심 어휘 6~8개. word는 지문에 쓰인 형태 그대로(한 단어), meaning은 2~6자 한국어 뜻. 쉬운 기본 단어 금지.
- dashedText: 정답의 근거가 되는 핵심 구절(8~25단어). 지문 글자 그대로 복사(대소문자·문장부호 포함).
- contentQuestion: 답이 본문에 직접 쓰여 있는 질문. 화자가 불분명한 내용을 특정 인물 말로 묻지 않는다.
- highlightText: dashedText보다 뒤에 나오는 한 문장으로, 빈칸·주제와 연결되는 예시나 근거 문장. 지문 글자 그대로 복사. dashedText와 겹치지 않는다.
- 모든 설명은 한국어.`;

  // 모델이 따옴표를 빠뜨린 JSON을 돌려주는 일이 잦아(실측 2번 중 1번) 읽을 수 있는 응답이 올 때까지 3번까지 다시 요청한다.
  // 읽지 못하면 그 지문은 Step 2 슬라이드 없이 빠지므로 재시도가 필요하다.
  let j: any = null;
  for (let attempt = 0; attempt < 3 && !j; attempt++) {
    try {
      const text = await groqChat(
        [{ role: 'user', content: prompt }],
        2500,
        'You are a Korean English teacher assistant. Return ONLY valid JSON. No markdown, no extra text.',
        undefined,
        [STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL]
      );
      const parsed = parseJsonLoose(text);
      const usable = parsed && (isGrammar ? Array.isArray(parsed.items) && parsed.items.length > 0 : true);
      if (usable) j = parsed;
    } catch (e) {
      console.error('generateInteractiveAct failed:', e);
    }
  }
  if (!j) return null;

  const mk = (type: SlideItem['type'], data: any): SlideItem => ({
    id: `${type}-${passageIndex}`, projectId: '', order: 0, type, layout: 'title-content', data, approved: false,
  });
  const answerChoice = typeof j.answerChoice === 'string' ? j.answerChoice.trim() : '';

  if (isGrammar) {
    // 질문 문장은 코드가 조합한다 (모델이 쓰면 "형태는/은", 예시 베끼기 같은 오류가 잦음)
    const circleToNum: Record<string, string> = { '①': '1', '②': '2', '③': '3', '④': '4', '⑤': '5' };
    const numOf = (n: unknown) => {
      const t = String(n ?? '').trim().replace(/[()번\s]/g, '');
      return circleToNum[t] ?? t;
    };
    const raw = (Array.isArray(j.items) ? j.items : [])
      .filter((it: any) => it && typeof it.focus === 'string' && it.focus.trim() && numOf(it.number) && !/[<>]|\bX\b/.test(it.focus))
      .slice(0, 3);
    raw.sort((a: any, b: any) => numOf(a.number).localeCompare(numOf(b.number)));
    const templates = [
      (n: string, f: string) => `${n}번에 ${f}${josa(f, '을', '를')} 물어보는 출제자의 의도는?`,
      (n: string, f: string) => `${n}번에 ${f}${josa(f, '을', '를')} 물어보는 건 이 문장이 어떤 문장이기에 그런지 생각해 봅시다!!`,
      (n: string, f: string) => `${n}번에 ${f}${josa(f, '은', '는')} 출제자가 무엇을 물어보는 걸까요?`,
    ];
    const items = raw.map((it: any, i: number) => {
      let focus = it.focus.trim().replace(/[?？.]+$/, '').replace(/(을|를|은|는)\/(을|를|은|는)$/, '');
      // 모델이 밑줄 친 낱말 대신 그 앞뒤 구절("individual successes", "self-focused agency or control")을
      // focus로 고르는 일이 잦다. 영어로만 된 focus는 지문에서 그 번호 바로 뒤의 낱말로 바꾼다.
      const marked = markedWordAfter(passageText, numOf(it.number));
      if (marked && !/[\uAC00-\uD7A3]/.test(focus)) focus = marked;
      return { question: templates[i](numOf(it.number), focus), answer: String(it.answer ?? '').trim(), emphasis: i > 0 };
    });
    if (!items.length) return null;
    return {
      act: mk('interactive-act', { title: 'Step 2 Interactive Act', interactiveKind: 'grammar', interactiveQuestions: items }),
      answer: mk('interactive-answer', { title: `Step 2 모범답안 — Passage ${passageIndex}`, interactiveKind: 'grammar', interactiveQuestions: items, correctChoice: answerChoice }),
      marks: {},
    };
  }

  const dashedText = exactIn(passageText, j.dashedText);
  let highlightText = exactIn(passageText, j.highlightText);
  if (highlightText && dashedText && (highlightText.includes(dashedText) || dashedText.includes(highlightText))) highlightText = '';
  const glosses = (Array.isArray(j.glosses) ? j.glosses : [])
    .filter((g: any) => g && typeof g.word === 'string' && typeof g.meaning === 'string' && new RegExp(`\\b${g.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(passageText))
    .slice(0, 8)
    .map((g: any) => ({ word: g.word.trim(), meaning: g.meaning.trim() }));

  const questions: { question: string; answer: string; emphasis?: boolean }[] = [];
  if (dashedText) questions.push({ question: '점선으로 밑줄 친 부분을 해석해 봅시다!!', answer: String(j.dashedTranslation ?? '').trim() });
  if (typeof j.contentQuestion === 'string' && j.contentQuestion.trim()) questions.push({ question: j.contentQuestion.trim(), answer: String(j.contentAnswer ?? '').trim() });
  if (highlightText) questions.push({ question: '노란 밑줄 친 문장이 의도하고 있는 숨은 의미를 추론해 봅시다!!', answer: String(j.inferenceAnswer ?? '').trim() });
  if (!questions.length) return null;

  return {
    act: mk('interactive-act', { title: '본문 이해 활동', interactiveKind: 'reading', interactiveQuestions: questions }),
    answer: mk('interactive-answer', { title: `Step 2 모범답안 — Passage ${passageIndex}`, interactiveKind: 'reading', interactiveQuestions: questions, correctChoice: answerChoice }),
    marks: { dashedText: dashedText || undefined, highlightText: highlightText || undefined, glosses },
  };
}
