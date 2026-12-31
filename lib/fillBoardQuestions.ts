import type { SlideItem } from './types';

export const isEmptyBoard = (s: SlideItem) => s.type === 'board-questions' && !s.data.interactiveQuestions?.length;

/** 정규 B유형: 비어 있는 질문 칠판을 지문마다 하나씩 채운다. 만들지 못한 개수를 돌려준다 */
export async function fillBoardQuestions(
  slides: SlideItem[],
  onProgress: (done: number, total: number) => void,
  onFilled?: (updated: SlideItem[]) => void
): Promise<number> {
  const targets = slides.filter(isEmptyBoard);
  let failed = 0;
  for (let i = 0; i < targets.length; i++) {
    onProgress(i + 1, targets.length);
    try {
      const res = await fetch('/api/generate-slides/board', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slideId: targets[i].id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onFilled?.(data.slides);
    } catch (e) {
      console.error('질문 생성 실패:', e);
      failed++;
    }
  }
  return failed;
}
