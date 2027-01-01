import type { SlideItem } from './types';

export const isEmptyBoard = (s: SlideItem) => s.type === 'board-questions' && !s.data.interactiveQuestions?.length;

async function fillOne(slideId: string): Promise<SlideItem[]> {
  const res = await fetch('/api/generate-slides/board', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slideId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data.slides;
}

/** 정규 B유형: 비어 있는 질문 칠판을 지문마다 하나씩 채운다. 실패한 지문은 잠시 쉬었다 한 번 더 해 보고, 끝내 만들지 못한 개수를 돌려준다 */
export async function fillBoardQuestions(
  slides: SlideItem[],
  onProgress: (done: number, total: number) => void,
  onFilled?: (updated: SlideItem[]) => void
): Promise<number> {
  const targets = slides.filter(isEmptyBoard);
  let left = targets;
  for (let round = 0; round < 2 && left.length; round++) {
    // AI 무료 한도는 1분 단위로 풀린다
    if (round > 0) await new Promise((r) => setTimeout(r, 30_000));
    const failed: SlideItem[] = [];
    for (let i = 0; i < left.length; i++) {
      onProgress(targets.length - left.length + i + 1, targets.length);
      try {
        onFilled?.(await fillOne(left[i].id));
      } catch (e) {
        console.error('질문 생성 실패:', e);
        failed.push(left[i]);
      }
    }
    left = failed;
  }
  return left.length;
}
