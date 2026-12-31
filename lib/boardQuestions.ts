// 정규 B유형: 유형별 사고 질문과 모범답안 생성
import { groqChat, parseJsonLoose, exactIn, isGrammarQuestionType, STRUCTURED_MODEL, STRUCTURED_FALLBACK_MODEL } from './claude';
import { boardTypeLabel, markedPhraseAfter, splitOrdering } from './board';
import type { SlideData, SlideItem } from './types';

const SYSTEM = 'You are an expert Korean high-school English teacher. Return ONLY valid JSON. No markdown, no extra text.';

// 유형마다 "무엇을 묻는가"가 다르다. 정답으로 가는 생각의 순서를 질문으로 만든다.
const GUIDES: [RegExp, string][] = [
  [/빈칸/, `질문 3개.
1) 빈칸 바로 앞뒤의 결정적 단서 표현을 따옴표로 인용하고, 그것이 무엇을 뜻하며 빈칸의 성격을 어떻게 좁히는지 묻는다.
2) 단서가 되는 다른 문장을 인용하고, 그 문장이 시사하는 바나 필자의 견해를 설명하게 한다.
3) 가장 헷갈리는 오답 선택지 하나를 번호와 함께 들어 "⑤ …을 정답에서 배제해야 하는 이유는?" 꼴로 묻는다. (정답 번호를 들면 안 된다)
말투 예시: 빈칸 뒤 “for which education cannot compensate”는 unmusical한 상태가 교육으로 바뀔 수 있음을 뜻하는가, 없음을 뜻하는가? 이 단서가 빈칸의 성격을 어떻게 좁혀 나가는가?`],
  [/순서/, `질문 2개.
1) 주어진 글의 내용을 짧게 짚고, 뒤에 이어질 단락의 연결어(however 등)나 지시어가 무엇을 받아 무엇을 전하려는지 묻는다.
2) 나머지 두 단락의 연결어·지시어가 어떤 성격(대조, 예시, 결과 등)이며 앞의 어느 부분과 이어지는지 설명하게 한다.
connectors에는 (A)(B)(C) 각 단락에서 순서의 단서가 되는 연결어·지시어를 지문 글자 그대로 1개씩 넣는다.
말투 예시: (C)의 'on the other hand'와 (A)의 'In contrast'는 어떤 성격을 지니고 있으며, (C)와 (A)에서 나온 문장을 읽고 어떤 부분을 ____하려는지 설명해 보자.`],
  [/삽입/, `질문 3개.
1) 주어진 문장의 연결어·지시어가 가리키는 내용이 무엇이어야 하는지 묻는다.
2) 주어진 문장이 들어갈 만한 두 자리를 비교하게 하되, 어느 쪽이 맞는지는 말하지 않는다. 각 자리의 앞뒤 문장 내용이 이어지는지 끊기는지 묻는다.
3) 주어진 문장 다음에는 어떤 내용이 와야 자연스러운지, 지문에서 그런 내용을 담은 문장을 찾게 한다. (몇 번 자리인지 말하지 않는다)`],
  [/무관|관계\s*없/, `질문 3개.
1) 글 전체가 다루는 중심 소재와 방향을 묻는다.
2) 소재는 비슷하지만 방향이 달라 보이는 두 문장을 번호로 들어 각각 무엇을 말하는지 비교하게 한다. (어느 쪽이 정답인지 말하지 않는다)
3) 글의 방향에서 벗어난 문장 하나를 찾아 뺐을 때, 그 앞뒤 문장이 어떤 표현으로 이어지는지 설명하게 한다. (몇 번인지 말하지 않는다)`],
  [/함의|함축/, `질문 3개. 밑줄 친 표현의 뜻으로 한 단계씩 다가가게 한다.
1) 밑줄 표현을 이해하는 데 필요한 핵심 개념·행동이 구체적으로 무엇인지 묻는다.
2) 그 개념을 밑줄 바로 앞 상황에 적용하면 어떤 뜻인지 묻는다. 필요하면 핵심어를 ____ 로 비운다.
3) 그 결과 밑줄 표현이 어떤 일이 일어난다/일어나지 않는다는 뜻인지 묻는다.
말투 예시: 암컷이 수컷을 넘어뜨리는 데 '성공한다면(If she succeeds)', 그 수컷은 이 종에서 바람직한 형질인 '____' 기준에서 어떤 판정을 받은 셈인가?`],
  [/요약/, `질문 3개.
1) 지문의 실험·사례·주장이 보여 주는 핵심 결과를 묻는다.
2) 요약문 빈칸 (A)에 해당하는 내용이 지문의 어느 표현에서 나오는지 묻는다.
3) 요약문 빈칸 (B)에 해당하는 내용이 지문의 어느 표현에서 나오는지 묻는다.
질문에 빈칸에 들어갈 낱말을 쓰지 않는다.`],
  [/어휘|낱말/, `질문 3개. 반드시 정답(부적절한 낱말) 번호를 포함한 번호 3개를 골라, 그 낱말이 문맥에 맞는지 판단할 근거가 되는 앞뒤 표현이 무엇인지 묻는다. 각 질문은 번호로 시작한다. 질문에서 맞다/틀리다를 말하지 않는다.`],
  [/심경/, `질문 3개. 처음 상황, 상황을 바꾼 사건, 그때 인물의 반응을 드러내는 표현을 차례로 묻는다. 심경을 나타내는 답을 질문에서 말하지 않는다.`],
];
const DEFAULT_GUIDE = `질문 3개.
1) 지문의 핵심 대립이나 구분(무엇에는 좋고 무엇에는 나쁜가, 통념과 필자의 생각 등)을 구분해서 설명하게 한다.
2) 핵심 문장을 따옴표로 인용하고, 그 문장의 뜻이 앞 내용과 어떻게 다르거나 이어지는지 묻는다.
3) 인용문·예시·연구가 필자의 어떤 주장을 뒷받침하는지 묻는다.
말투 예시: 글쓴이는 'contentment'가 무엇에는 이롭고(benefit) 무엇에는 위협(threat)이 된다고 하나? — 두 대상을 구분해서 설명하시오.`;

const GRAMMAR_GUIDE = `질문 3~4개. 번호 3~4개를 고르되 틀린 번호를 반드시 포함하고, 나머지는 학생이 헷갈리기 쉬운 번호로 고른다. 번호 하나에 질문 하나.
- 각 질문은 그 번호와 밑줄 표현으로 시작한다. 예: "① that: 뒤에 이어지는 절은 완전한가, 불완전한가? 이때 that은 관계대명사인가, 명사절 접속사인가?"
- 능동·수동, 완전·불완전, 관계대명사·접속사, 병렬 같은 문법 용어를 써도 된다. 단, 두 갈래로 묻고 어느 쪽인지는 말하지 않는다.
- 구조가 긴 번호는 해당 문장을 인용하고 "문장 구조를 나누고 왜 이 형태인지 설명하시오"로 물어도 된다.
- 해석이나 의미로 판단하게 하지 말고 오직 구조 규칙으로 판단하게 한다.
- 질문에 "틀린 것은", "맞는 이유" 같은 정답 힌트를 넣지 않는다.
- answer는 구조 규칙으로 설명하고 끝에 반드시 (맞음) 또는 (틀림 → 고친 형태)를 붙인다. 고친 형태는 그 자리에 바로 바꿔 넣을 수 있는 낱말만 쓴다. number에는 그 번호를 ①~⑤로 쓴다.
말투 예시: ④ “a conversational verbosity typically ( using / used )”: 수식받는 명사 verbosity와 동사 use는 능동 관계인가, 수동 관계인가? 태를 어떤 기준으로 정하는가?`;

type Plan = { model: string; extra?: Record<string, unknown> };
const GPT: Plan = { model: STRUCTURED_MODEL, extra: { reasoning_effort: 'medium' } };
const GPT_SMALL: Plan = { model: 'openai/gpt-oss-20b', extra: { reasoning_effort: 'medium' } };
const QWEN: Plan = { model: STRUCTURED_FALLBACK_MODEL };

async function askJson(plan: Plan, prompt: string, maxTokens: number): Promise<any | null> {
  try {
    const raw = await groqChat([{ role: 'user', content: prompt }], maxTokens, SYSTEM, { response_format: { type: 'json_object' }, ...plan.extra }, [plan.model]);
    const j = parseJsonLoose(raw);
    if (!j) console.error('[board] JSON이 아닌 응답:', plan.model, raw.slice(0, 120));
    return j;
  } catch (e) {
    console.error('[board] AI 응답 실패:', plan.model, String(e).slice(0, 200));
    return null;
  }
}

const squash = (v: string) => v.toLowerCase().replace(/[\u2010-\u2015-]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** 따옴표로 인용한 영어가 지문·선택지에 실제로 있는지 본다. 없는 인용을 돌려준다 */
export function unknownQuotes(value: string, source: string): string[] {
  const src = ` ${squash(source)} `;
  const quotes = [...value.matchAll(/[“"]([^“”"]+)[”"]|[‘']((?:[^‘’']|['’](?=[a-z]))+)[’'](?![a-z])/g)].map((m) => m[1] ?? m[2]);
  return quotes.filter((q) => {
    // 줄임표·고르기 괄호( using / used )·빈칸은 나눠서 앞뒤만 확인하고, 한글 풀이는 뺀다
    const parts = q.replace(/\([^)]*\)/g, '…').split(/…|\.{3}|_{2,}|[①-⑤]|[가-힣]+/).map(squash).filter((x) => /[a-z]{2}/.test(x));
    return parts.some((x) => !src.includes(` ${x} `));
  });
}

const circleOf = (v: unknown): string => {
  const t = String(v ?? '');
  const c = t.match(/[①②③④⑤]/)?.[0];
  if (c) return c;
  const n = t.match(/[1-5]/)?.[0];
  return n ? '①②③④⑤'[Number(n) - 1] : '';
};

const SOLVE_HINTS: [RegExp, string][] = [
  [/어법/, '오직 구조 규칙(완전/불완전 절, 수일치, 태, 병렬, 품사 자리)으로 판단한다.'],
  [/빈칸/, '빈칸 문장이 필자 자신의 생각인지, 필자가 소개하거나 비판하는 통념의 내용인지 먼저 구분한다. 그 입장에서 빈칸 앞뒤의 조건을 글자 그대로 모두 만족하는 말을 고른다.'],
  [/순서/, '다섯 순서를 하나씩 실제로 이어 읽고, 각 단락 첫 문장의 연결어·지시어가 바로 앞 단락의 무엇을 받는지 확인한다.'],
  [/삽입/, '다섯 자리에 하나씩 실제로 넣어 앞 문장, 주어진 문장, 뒤 문장을 이어 읽고, 뒤 문장이 주어진 문장의 내용을 이어받는지까지 확인한다.'],
];

const solveHint = (type: string) => SOLVE_HINTS.find(([re]) => re.test(type))?.[1] ?? '';

/** 질문을 만든 큰 모델의 정답을 대조하려고, 한도가 따로인 작은 두 모델이 같은 문제를 따로 푼다 */
async function checkAnswers(problem: string, type: string): Promise<string[]> {
  const prompt = `다음 수능형 영어 문제를 풀어라. ${solveHint(type)} 먼저 선택지마다 맞는지 틀린지 지문의 근거를 짧게 따져 본 뒤 정답을 고른다.

${problem}

Return ONLY JSON: {"why":"선택지별 검토","answer":"<정답 번호>"}`;
  const answers = await Promise.all([GPT_SMALL, QWEN].map(async (plan) => circleOf((await askJson(plan, prompt, 3000))?.answer)));
  return answers.filter(Boolean);
}

/** 질문에 정답이 그대로 드러났는지 본다 (번호를 하나씩 묻는 어법·어휘는 제외) */
export function leaksAnswer(question: string, answer: string, choices: string[], text: string): boolean {
  if (!answer) return false;
  // 번호를 둘 이상 들어 비교하게 하는 질문은 어느 쪽인지 말한 것이 아니다
  if (question.includes(answer) && new Set(question.match(/[①-⑤]/g)).size < 2) return true;
  const src = ` ${squash(text)} `, q = ` ${squash(question)} `;
  // 요약문처럼 "(A) quit … (B) persistence" 꼴이면 낱말마다, 아니면 선택지 전체를 찾는다
  const raw = (choices['①②③④⑤'.indexOf(answer)] ?? '').replace(/^\s*[①-⑤]/, '');
  const parts = raw.split(/\s+[-–—]\s+|…+|·+|\.{2,}|\([A-C]\)/).map(squash).filter((x) => x.length > 2);
  return parts.some((x) => q.includes(` ${x} `) && !src.includes(` ${x} `));
}

const mk = (type: SlideItem['type'], index: number, data: SlideData): SlideItem => ({
  id: `${type}-${index}`, projectId: '', order: 0, type, layout: 'title-content', data, approved: false,
});

function pairSlides(source: SlideData, index: number, extra: Partial<SlideData>): [SlideItem, SlideItem] {
  const p = source.passage!;
  const label = [p.questionNumber ? `${p.questionNumber}번` : `지문 ${index}`, boardTypeLabel(p.questionType ?? '')].filter(Boolean).join(' ');
  const interactiveQuestions = extra.interactiveQuestions ?? [];
  return [
    mk('board-questions', index, {
      title: `${label} 질문`, interactiveQuestions, connectors: extra.connectors,
      passage: { text: p.text, questionNumber: p.questionNumber, questionType: p.questionType, footnotes: p.footnotes },
    }),
    mk('interactive-answer', index, {
      title: `모범답안 — ${label}`, interactiveQuestions, correctChoice: extra.correctChoice, answerWarning: extra.answerWarning,
    }),
  ];
}

/** 질문을 아직 만들지 않은 질문 칠판·모범답안 한 쌍 */
export function emptyBoardQuestions(source: SlideData, index: number): [SlideItem, SlideItem] {
  return pairSlides(source, index, {});
}

export async function generateBoardQuestions(
  data: SlideData,
  index: number
): Promise<{ questions: SlideItem; answer: SlideItem; ok: boolean }> {
  const p = data.passage!;
  const type = p.questionType ?? '';
  const isGrammar = isGrammarQuestionType(type) && !/어휘|낱말/.test(type);
  let text = p.text.replace(/\s+/g, ' ').trim();
  // 문장 삽입: 지문 앞에 주어진 문장이 붙어 있으면 뗀다. 그대로 주면 AI가 이미 들어간 문장으로 읽어 틀린다
  const given = /삽입/.test(type) ? (p.underlinedText ?? '').replace(/\s+/g, ' ').trim() : '';
  if (given && text.startsWith(given)) text = text.slice(given.length).trim();
  const isOrdering = /순서/.test(type);
  // 번호가 지문 안에 있는 유형은 선택지가 번호뿐이라 AI에게 따로 주지 않는다
  const isInline = isGrammar || /어휘|낱말|삽입|무관/.test(type);
  const choices = isInline ? [] : (Array.isArray(data.choices) ? data.choices : []).map(String);
  const problem = [
    `유형: ${type}`, p.stem ? `발문: ${p.stem}` : '', `지문: ${text}`,
    p.underlinedText ? `${/삽입/.test(type) ? '주어진 문장' : '밑줄 친 부분'}: ${p.underlinedText}` : '',
    choices.length ? `선택지:\n${choices.join('\n')}` : '',
    p.footnotes?.length ? `각주: ${p.footnotes.join(' / ')}` : '',
  ].filter(Boolean).join('\n');

  const warnings: string[] = [];
  const guide = isGrammar ? GRAMMAR_GUIDE : GUIDES.find(([re]) => re.test(type))?.[1] ?? DEFAULT_GUIDE;
  const checking = checkAnswers(problem, type);
  const prompt = `고등학교 영어 수업에서 칠판에 띄울 사고 질문과 교사용 모범답안을 만든다. 학생이 질문에 답하다 보면 스스로 정답에 이르게 하는 것이 목적이다.

${problem}

먼저 문제를 직접 푼다. ${solveHint(type)} 선택지마다 근거를 따져 why에 짧게 적고 answerChoice를 정한 뒤, 그 정답에 맞게 질문과 답을 만든다. (질문에는 정답을 드러내지 않는다)
질문 구성:
${guide}

공통 규칙:
- 한국어로 쓰고, 지문의 영어 표현은 글자 그대로 따옴표로 인용한다. 지문에 없는 영어 표현은 절대 인용하지 않는다.
- 말투 예시는 말투와 깊이만 참고하고 내용은 베끼지 않는다. 반드시 위 지문의 표현으로 묻는다.
- 질문은 1~2문장(120자 안팎). 영어 문장을 통째로 인용할 때만 더 길어도 된다.
- 답은 지문에 분명한 근거가 있어야 한다. 화자가 불분명한 말을 특정 인물의 말로 묻지 않는다.
- 질문 안에서 정답 번호나 답을 미리 말하지 않는다. 필자의 주장·요지·글의 순서를 질문에서 요약해 알려 주지도 않는다.
- 질문 앞에 "1.", "2." 같은 순번을 붙이지 않는다.
- answer는 근거가 되는 영어 표현을 짚어 주는 한국어 1~3문장.

Return ONLY valid JSON:
{"why":"선택지별 검토","answerChoice":"<정답 번호>","questions":[{${isGrammar ? '"number":"①",' : ''}"question":"...","answer":"..."}]${isOrdering ? ',"connectors":["however,"]' : ''}}`;

  const clean = (j: any) => (Array.isArray(j?.questions) ? j.questions : [])
    .filter((q: any) => q && typeof q.question === 'string' && q.question.trim() && typeof q.answer === 'string' && q.answer.trim())
    .slice(0, 4)
    .map((q: any) => ({ number: circleOf(q.number), question: q.question.trim().replace(/^\d+\s*[.)]\s*/, ''), answer: q.answer.trim() }));
  const source = [text, p.underlinedText ?? '', choices.join(' '), (p.footnotes ?? []).join(' ')].join(' ');
  type Item = { number: string; question: string; answer: string };
  const problemsOf = (list: Item[], answer: string): string[] => {
    // 어법 답안은 고친 형태(지문에 없는 낱말)를 인용하는 것이 정상이라 질문만 본다
    const bad = list.flatMap((q) => [...unknownQuotes(q.question, source), ...(isGrammar ? [] : unknownQuotes(q.answer, source))]);
    const out = bad.length ? [`지문에 없는 표현을 인용함: ${[...new Set(bad)].slice(0, 4).join(', ')}`] : [];
    if (isGrammar && answer) {
      const wrong = list.filter((q) => /\(\s*틀림/.test(q.answer)).map((q) => q.number);
      if (wrong.length !== 1 || wrong[0] !== answer) out.push(`정답 번호(${answer})와 번호별 맞음·틀림 표시가 서로 다름`);
    }
    if (!isGrammar && !/어휘|낱말/.test(type) && list.some((q) => leaksAnswer(q.question, answer, choices, text))) out.push('질문에 정답이 그대로 드러남');
    return out;
  };

  let best: { j: any; items: Item[]; issues: string[] } | null = null;
  for (const plan of [GPT, QWEN, GPT]) {
    const retry = best?.issues.length ? `\n\n앞서 만든 답에 이런 문제가 있었다. 고쳐서 다시 만든다: ${best.issues.join(' / ')}` : '';
    const j = await askJson(plan, prompt + retry, plan === GPT ? 3000 : 1600);
    const list: Item[] = clean(j);
    if (list.length < 2) continue;
    const issues = problemsOf(list, circleOf(j.answerChoice));
    if (!best || issues.length < best.issues.length) best = { j, items: list, issues };
    if (!issues.length) break;
  }
  const j = best?.j;
  const items: Item[] = best?.items ?? [];
  const answerChoice = circleOf(j?.answerChoice);
  const others = await checking;
  if (!answerChoice) warnings.push('AI가 정답을 고르지 못했습니다. 정답을 직접 확인해 주세요.');
  else if (others.some((v) => v !== answerChoice)) {
    warnings.push(`AI 풀이가 갈렸습니다(이 답안 ${answerChoice} / 다른 풀이 ${others.join(', ')}). 정답을 꼭 확인해 주세요.`);
  } else if (!others.length) warnings.push('다른 AI로 대조하지 못했습니다. 정답을 확인해 주세요.');
  warnings.push(...(best?.issues ?? []).map((x) => `${x}. 확인해 주세요.`));

  // 번호를 하나씩 묻는 유형은 번호 순서대로 놓는다
  if (/어법|어휘|낱말/.test(type)) {
    const rank = (q: Item) => '①②③④⑤'.indexOf(q.number || circleOf(q.question.match(/[①-⑤]/)?.[0]));
    items.sort((a, b) => rank(a) - rank(b));
  }
  if (isGrammar) {
    for (const q of items) {
      // 번호와 밑줄 표현이 빠졌으면 지문에서 읽어 붙인다
      if (q.number && !q.question.includes(q.number)) {
        q.question = `${q.number} ${markedPhraseAfter(text, text.indexOf(q.number)).trim()}: ${q.question}`;
      }
    }
  }
  const connectors = isOrdering && splitOrdering(text)
    ? (Array.isArray(j?.connectors) ? j.connectors : []).map((c: unknown) => exactIn(text, String(c ?? '').replace(/^\s*(?:\([ABC]\)\s*:?)?\s*[‘’“”"']*|[‘’“”"',.\s]+$/g, ''))).filter(Boolean).slice(0, 6)
    : [];
  if (!items.length) warnings.push('질문을 만들지 못했습니다. ‘빠진 질문 채우기’를 눌러 주세요.');

  const [questions, answer] = pairSlides(data, index, {
    interactiveQuestions: items.map(({ question, answer: a }) => ({ question, answer: a })),
    connectors: connectors.length ? connectors : undefined,
    correctChoice: answerChoice, answerWarning: warnings.join(' ') || undefined,
  });
  return { ok: items.length > 0, questions, answer };
}
