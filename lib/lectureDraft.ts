import { prisma } from './prisma';
import { newLectureInfo } from './lecture';
import type { LectureInfo } from './types';

/** 새 콘티의 표지 내용. 같은 반(강의명)의 가장 최근 표지에서 시간·과제·공지를 이어받는다 */
export async function draftLecture(p: { id?: string; name: string; grade: string; topic: string; className: string; classDay: string }): Promise<LectureInfo> {
  const key = p.className.trim() || p.name.trim();
  const last = await prisma.slide.findFirst({
    where: {
      type: 'cover',
      data: { contains: '"lecture":' },
      project: { OR: [{ className: key }, { name: key }] },
      ...(p.id ? { projectId: { not: p.id } } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });
  return newLectureInfo(p, last ? JSON.parse(last.data).lecture : undefined);
}
