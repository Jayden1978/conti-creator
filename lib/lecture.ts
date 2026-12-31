// 정규 콘티 앞부분: 강의 안내 표지 → 학습 피드백 → 공통문제 풀이
import type { LectureInfo, SlideData, SlideItem } from './types';

export const LECTURE_FIELDS: { key: keyof LectureInfo; label: string; multiline?: boolean; hint?: string }[] = [
  { key: 'name', label: '강의명' },
  { key: 'time', label: '강의시간', hint: '예: 목요일(7시~10시) / 토요일(1시~4시)' },
  { key: 'goal', label: '강의 목표' },
  { key: 'material', label: '수업자료' },
  { key: 'homework', label: '과제구성' },
  { key: 'notice', label: '중요 공지사항', multiline: true },
  { key: 'reminder', label: '과제·복습 안내 (노란 글씨)', multiline: true },
  { key: 'slogan', label: '오른쪽 큰 글씨' },
  { key: 'profile', label: '선생님 소개', multiline: true },
];

const DEFAULTS = {
  notice: '어법은 반드시 노트에 이론 정리하기!!\n항상 화면은 켜고 수업에 참여하기!!',
  reminder: '과제 40분 이상 그리고 복습 30분이상!\n미테1,2 40분 이상 되지 않으면 폰1입니다!!',
  slogan: '대학가자!!',
  profile: '러닝퍼실리테이터 제이든\n現 영어과 대표강사\n現 영어과 부원장\n수강기호 : Jayden',
};

type ProjectInfo = { name: string; grade: string; topic: string; className: string; classDay: string };

/** 새 표지 내용. 같은 반의 지난 표지가 있으면 시간·과제·공지 등 매번 같은 내용은 이어받는다 */
export function newLectureInfo(p: ProjectInfo, last?: LectureInfo): LectureInfo {
  const topic = p.topic.trim();
  return {
    ...DEFAULTS,
    homework: '',
    ...last,
    name: p.className.trim() || p.name.trim(),
    time: p.classDay.trim() || last?.time || '',
    goal: `${topic} 해결하기!`,
    material: topic.startsWith(p.grade) ? topic : `${p.grade} ${topic}`,
  };
}

const slide = (type: SlideItem['type'], data: SlideData): SlideItem => ({
  id: type, projectId: '', order: 0, type, layout: 'title-content', data, approved: false,
});

export function openingSlides(lecture: LectureInfo, problemImages: SlideData['problemImages'] = []): SlideItem[] {
  return [
    slide('cover', { title: lecture.name, lecture }),
    slide('feedback', { title: '학습 피드백', variant: 'board' }),
    slide('common-qa', { title: '공통문제 풀이', variant: 'board', problemImages }),
  ];
}

/** 입력칸으로 직접 고치는 장인지 (AI 편집 대신) */
export const isFormSlide = (s: SlideItem) => !!s.data.lecture || (s.type === 'common-qa' && s.data.variant === 'board');
