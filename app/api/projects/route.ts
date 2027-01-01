import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { NAESHIN } from '@/lib/contiType';
import { draftLecture } from '@/lib/lectureDraft';

export async function GET() {
  try {
    const projects = await prisma.project.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { slides: true } } },
    });
    return NextResponse.json(projects.map(p => ({
      id: p.id,
      name: p.name,
      subject: p.subject,
      grade: p.grade,
      topic: p.topic,
      contiType: p.contiType,
      status: p.status,
      slideCount: p._count.slides,
      createdAt: p.createdAt,
    })));
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'DB error' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const data = {
      name: body.name,
      subject: body.subject || '영어',
      grade: body.grade,
      topic: body.topic,
      contiType: body.contiType || '정규수업용',
      className: body.className || '',
      classDay: body.classDay || '',
      status: 'analyze',
    };
    // 정규 콘티는 입력한 과제구성을 표지에 미리 적어 둔다 (슬라이드를 만들 때 이 표지를 그대로 쓴다)
    let cover;
    if (data.contiType !== NAESHIN) {
      const lecture = await draftLecture(data);
      if (body.homework?.trim()) lecture.homework = body.homework.trim();
      cover = { create: { order: 0, type: 'cover', layout: 'title-content', data: JSON.stringify({ title: lecture.name, lecture }) } };
    }
    const project = await prisma.project.create({ data: { ...data, slides: cover } });
    return NextResponse.json(project);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'DB error' }, { status: 500 });
  }
}
