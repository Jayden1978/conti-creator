import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateBoardQuestions } from '@/lib/boardQuestions';

// 지문 하나의 질문 칠판과 모범답안을 채운다. AI 무료 한도에 걸리면 기다렸다 다시 부르므로 넉넉히 잡는다.
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const { slideId } = await req.json();
    const target = await prisma.slide.findUnique({ where: { id: String(slideId ?? '') } });
    if (!target || target.type !== 'board-questions') return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // 다른 창에서 이미 채웠으면 다시 만들지 않는다
    const answerOf = { projectId: target.projectId, order: target.order + 1, type: 'interactive-answer' };
    if (JSON.parse(target.data).interactiveQuestions?.length) {
      const pair = [target, await prisma.slide.findFirst({ where: answerOf })].filter((s) => s !== null);
      return NextResponse.json({ slides: pair.map((s) => ({ ...s, data: JSON.parse(s.data) })) });
    }

    const [board, answer] = await Promise.all([
      prisma.slide.findFirst({ where: { projectId: target.projectId, order: target.order - 1, type: 'board-passage' } }),
      prisma.slide.findFirst({ where: answerOf }),
    ]);
    if (!board || !answer) return NextResponse.json({ error: '짝이 되는 지문이나 모범답안 장을 찾을 수 없습니다.' }, { status: 409 });

    const nth = await prisma.slide.count({ where: { projectId: target.projectId, type: 'board-passage', order: { lte: board.order } } });
    const made = await generateBoardQuestions(JSON.parse(board.data), nth);
    if (!made.ok) return NextResponse.json({ error: '질문을 만들지 못했습니다.' }, { status: 502 });

    const [q, a] = await prisma.$transaction([
      prisma.slide.update({ where: { id: target.id }, data: { data: JSON.stringify(made.questions.data) } }),
      prisma.slide.update({ where: { id: answer.id }, data: { data: JSON.stringify(made.answer.data) } }),
    ]);
    return NextResponse.json({ slides: [q, a].map((s) => ({ ...s, data: JSON.parse(s.data) })) });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
