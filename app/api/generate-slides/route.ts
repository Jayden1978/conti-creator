import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateSlides, generateVocabAndOXSlides, generateGrammarSlides, generateGrammarChainSlide, generateReadingActivitySlide, generateLineEnglishSlides, generateInteractiveAct } from '@/lib/claude';
import { emptyBoardQuestions } from '@/lib/boardQuestions';
import { REGULAR_B } from '@/lib/contiType';
import { newLectureInfo, openingSlides } from '@/lib/lecture';
import type { Project } from '@/app/generated/prisma/client';
import type { SlideData, SlideItem } from '@/lib/types';

const isGrammarJudgePassage = (questionType: string | undefined) => /어법성|어법 판단|어법상/i.test(questionType || '');

// 표지 → 학습 피드백 → 공통문제 풀이. 재생성해도 직접 고친 표지와 넣어 둔 문제 사진은 남긴다
async function opening(project: Project): Promise<SlideItem[]> {
  const parse = (s: { data: string } | null): SlideData => (s ? JSON.parse(s.data) : {});
  const [cover, problem, lastCover] = await Promise.all([
    prisma.slide.findFirst({ where: { projectId: project.id, type: 'cover' } }),
    prisma.slide.findFirst({ where: { projectId: project.id, type: 'common-qa' } }),
    // 같은 이름(반)의 가장 최근 표지에서 시간·과제·공지를 이어받는다
    prisma.slide.findFirst({
      where: { type: 'cover', projectId: { not: project.id }, project: { name: project.name }, data: { contains: '"lecture":' } },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  return openingSlides(parse(cover).lecture ?? newLectureInfo(project, parse(lastCover).lecture), parse(problem).problemImages);
}

export async function POST(req: Request) {
  try {
    const { projectId } = await req.json();

    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    if (!project.analysis) return NextResponse.json({ error: 'No analysis' }, { status: 400 });

    const isNaeshin = project.contiType === '내신대비용';
    const baseSlides = await generateSlides(project.analysis, [], project.contiType);
    for (const s of baseSlides) {
      if (s.type === 'cover') {
        s.data = { ...s.data, className: project.className || undefined, classDay: project.classDay || undefined };
      }
    }
    const passageSlides = baseSlides.filter(s => s.type === 'passage');

    let allSlides: SlideItem[];

    if (isNaeshin) {
      // 내신대비용: [표지] → 지문마다 [지문 → 단어정리 → 내용확인 → 내용확인정답 → 어법퀴즈 → 어법퀴즈정답] → [오늘 수업 되돌아보기]
      allSlides = [];

      // 표지 + 학습목표 슬라이드 (baseSlides에서 가져오기)
      const coverSlides = baseSlides.filter(s => ['cover', 'objectives'].includes(s.type));
      allSlides.push(...coverSlides);

      for (let i = 0; i < passageSlides.length; i++) {
        const ps = passageSlides[i];
        const passageText = ps.data.passage?.text ?? '';
        const passageTitle = ps.data.passage?.source ?? (ps.data.title ?? `Passage ${i + 1}`);

        allSlides.push(ps);

        allSlides.push(...generateLineEnglishSlides(passageText, passageTitle, i + 1));

        const vocabOX = await generateVocabAndOXSlides(passageText, passageTitle, i + 1);
        allSlides.push(...vocabOX.filter(s => s.type === 'vocabulary'));

        const readingActivity = await generateReadingActivitySlide(passageText, passageTitle, i + 1, true);
        allSlides.push(readingActivity);
        allSlides.push({
          id: `reading-answer-${i + 1}`, projectId: '', order: 0,
          type: 'reading-answer', layout: 'title-content',
          data: {
            title: `독해 정답 — Passage ${i + 1}`,
            subQuestions: readingActivity.data.subQuestions,
            answers: readingActivity.data.answers,
          },
          approved: false,
        });

        allSlides.push(...vocabOX.filter(s => s.type === 'ox-quiz' || s.type === 'ox-answer'));

        if (isGrammarJudgePassage(ps.data.passage?.questionType)) {
          const chain = await generateGrammarChainSlide(passageText, passageTitle, i + 1);
          if (chain) allSlides.push(chain);
        } else {
          const grammar = await generateGrammarSlides(passageText, passageTitle, i + 1, true);
          allSlides.push(...grammar);
        }
      }

      // 7. 오늘 수업 되돌아보기
      allSlides.push({
        id: 'micro-feedback-final', projectId: '', order: 0,
        type: 'micro-feedback', layout: 'title-content',
        data: {
          title: '오늘 수업 되돌아보기',
          items: [
            '오늘 배운 내용 중 가장 기억에 남는 것은?',
            '어려웠던 부분은 무엇인가요?',
            '이해도를 스스로 평가해보세요 (⭐~⭐⭐⭐⭐⭐)',
          ],
        },
        approved: false,
      });
    } else if (project.contiType === REGULAR_B) {
      // 정규 B유형: 표지 → 학습 피드백 → 공통문제 풀이 → 지문마다 [문제 칠판 → 질문 칠판 → 모범답안(교사용)]
      allSlides = await opening(project);
      for (let i = 0; i < passageSlides.length; i++) {
        const board: SlideItem = { ...passageSlides[i], type: 'board-passage' };
        // 질문은 /api/generate-slides/board 가 지문마다 따로 채운다 (한 번에 만들면 서버 시간 제한을 넘는다)
        allSlides.push(board, ...emptyBoardQuestions(board.data, i + 1));
      }
    } else {
      // 정규 A유형: 표지 → 학습 피드백 → 공통문제 풀이 → 문제 원형 그대로(발문·지문·각주·선택지 + Step 1 풀어보기)
      //   → Step 2 Interactive Act(독해: 해석·내용·숨은 의미 / 어법: 번호별 출제 의도) → 모범답안
      allSlides = await opening(project);

      for (let i = 0; i < passageSlides.length; i++) {
        const ps = passageSlides[i];
        const passageText = ps.data.passage?.text ?? '';
        const act = await generateInteractiveAct(
          passageText,
          ps.data.passage?.questionType ?? '',
          Array.isArray(ps.data.choices) ? ps.data.choices : [],
          i + 1
        );
        if (act && ps.data.passage) {
          ps.data.passage = { ...ps.data.passage, ...act.marks };
        }
        allSlides.push(ps);
        if (act) allSlides.push(act.act, act.answer);
      }

    }

    // 새 슬라이드가 다 만들어진 뒤에 지운다 (AI 오류로 기존 콘티와 넣어 둔 사진이 사라지지 않게)
    await prisma.$transaction([prisma.slide.deleteMany({ where: { projectId } }), prisma.slide.createMany({
      data: allSlides.map((s, i) => ({
        projectId,
        order: i,
        type: s.type,
        layout: s.layout,
        data: JSON.stringify(s.data),
        approved: false,
      })),
    })]);

    await prisma.project.update({ where: { id: projectId }, data: { status: 'slides' } });

    const created = await prisma.slide.findMany({
      where: { projectId },
      orderBy: { order: 'asc' },
    });

    return NextResponse.json({ slides: created.map(s => ({ ...s, data: JSON.parse(s.data) })) });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
