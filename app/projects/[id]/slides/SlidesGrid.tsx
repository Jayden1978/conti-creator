'use client';

import { useEffect, useState } from 'react';
import SlideRenderer, { COVER_W, COVER_H, SLIDE_W, SLIDE_H, PASSAGE_W, PASSAGE_H, NAESHIN_W, NAESHIN_H } from '@/components/SlideRenderer';
import { BOARD_W, BOARD_H } from '@/components/BoardSlide';
import SlideApproveToggle from './SlideApproveToggle';
import SlideEditModal from '@/components/SlideEditModal';
import { isFormSlide } from '@/lib/lecture';
import { fillBoardQuestions, isEmptyBoard } from '@/lib/fillBoardQuestions';
import type { SlideItem } from '@/lib/types';

const THUMB_W = 220;

function thumbScale(slide: SlideItem, contiType: string): { scale: number; w: number; h: number } {
  if (slide.type === 'board-passage' || slide.type === 'board-questions') {
    const scale = THUMB_W / BOARD_W;
    return { scale, w: THUMB_W, h: Math.round(BOARD_H * scale) };
  }
  const isPassage = slide.type === 'passage';
  const isCover = slide.type === 'cover';
  const isWide = ['feedback', 'assignment-feedback', 'common-qa', 'objectives', 'summary', 'micro-feedback'].includes(slide.type);
  // Step 질문·모범답안 장은 지문 장과 같은 폭으로 그려진다
  if (slide.type === 'interactive-act' || slide.type === 'interactive-answer') {
    const scale = THUMB_W / PASSAGE_W;
    return { scale, w: THUMB_W, h: Math.round(PASSAGE_H * scale) };
  }
  const isNaeshinPassage = isPassage && contiType === '내신대비용';
  const isRegularPassage = isPassage && !isNaeshinPassage;

  const W = (isCover || isWide) ? COVER_W : isNaeshinPassage ? NAESHIN_W : isRegularPassage ? PASSAGE_W : SLIDE_W;
  const H = (isCover || isWide) ? COVER_H : isNaeshinPassage ? NAESHIN_H : isRegularPassage ? PASSAGE_H : SLIDE_H;
  const scale = THUMB_W / W;
  return { scale, w: THUMB_W, h: Math.round(H * scale) };
}

export default function SlidesGrid({ slides: initialSlides, contiType, projectId }: { slides: SlideItem[]; contiType: string; projectId: string }) {
  const [slides, setSlides] = useState<SlideItem[]>(initialSlides);
  const [preview, setPreview] = useState<SlideItem | null>(null);
  const [editing, setEditing] = useState<SlideItem | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [progress, setProgress] = useState('');

  // 정규 B유형: 질문 칠판을 지문마다 하나씩 채운다
  const fillQuestions = async (list: SlideItem[]) => {
    const failed = await fillBoardQuestions(
      list,
      (done, total) => setProgress(`질문 만드는 중 ${done}/${total}`),
      (updated) => setSlides(prev => prev.map(s => updated.find(u => u.id === s.id) ?? s))
    );
    setProgress('');
    if (failed) alert(`지문 ${failed}개의 질문을 만들지 못했습니다. 잠시 뒤 ‘빠진 질문 채우기’를 눌러 주세요.`);
  };

  const handleFill = async () => {
    setRegenerating(true);
    try { await fillQuestions(slides); } finally { setRegenerating(false); setProgress(''); }
  };

  // 만드는 도중에 화면을 옮겼거나 일부가 실패했으면, 이 화면을 열 때 이어서 채운다
  useEffect(() => {
    if (!initialSlides.some(isEmptyBoard)) return;
    const timer = setTimeout(handleFill, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRegenerate = async () => {
    if (!confirm('슬라이드를 다시 생성하시겠습니까? 현재 슬라이드는 삭제됩니다.')) return;
    setRegenerating(true);
    try {
      const res = await fetch('/api/generate-slides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      if (data.slides) {
        const next: SlideItem[] = data.slides.map((s: any) => ({ ...s, data: typeof s.data === 'string' ? JSON.parse(s.data) : s.data }));
        setSlides(next);
        await fillQuestions(next);
      }
    } catch (e) {
      alert('오류가 발생했습니다: ' + e);
    } finally {
      setRegenerating(false);
    }
  };

  const handleUpdated = (updated: SlideItem) => {
    setSlides(prev => prev.map(s => s.id === updated.id ? updated : s));
    setEditing(updated);
  };

  return (
    <div>
      <div className="flex justify-end gap-3 mb-4">
        {!regenerating && slides.some(isEmptyBoard) && (
          <button
            onClick={handleFill}
            className="text-sm px-4 py-2 rounded-lg text-white hover:opacity-90 transition"
            style={{ background: '#16a34a' }}
          >
            빠진 질문 채우기
          </button>
        )}
        <button
          onClick={handleRegenerate}
          disabled={regenerating}
          className="text-sm px-4 py-2 rounded-lg text-white disabled:opacity-50 hover:opacity-90 transition"
          style={{ background: '#F97316' }}
        >
          {regenerating ? progress || '재생성 중...' : '슬라이드 재생성'}
        </button>
      </div>
      <div className="flex flex-wrap gap-6 justify-start">
        {slides.map((slide, i) => {
          const { scale, w, h } = thumbScale(slide, contiType);
          return (
            <div key={slide.id} className="flex flex-col items-center">
              {/* 썸네일 */}
              <div className="relative group" style={{ width: w, height: h }}>
                <button
                  onClick={() => setPreview(slide)}
                  className="rounded-lg overflow-hidden border-2 border-gray-700 hover:border-blue-400 transition shadow w-full h-full"
                >
                  <div className="text-left" style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: w / scale, height: h / scale }}>
                    <SlideRenderer slide={slide} contiType={contiType} />
                  </div>
                </button>
                {isEmptyBoard(slide) && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-sm" style={{ color: '#FFC20E' }}>
                    {regenerating ? '질문 만드는 중…' : '질문이 아직 없습니다'}
                  </div>
                )}
                {/* 편집 버튼 (호버 시) */}
                <button
                  onClick={() => setEditing(slide)}
                  className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition text-white text-xs px-2 py-1 rounded-md"
                  style={{ background: '#F97316' }}
                >
                  편집
                </button>
              </div>

              <div className="mt-2 flex items-center gap-2">
                <span className="text-xs text-gray-500">{i + 1}</span>
                <SlideApproveToggle slideId={slide.id} approved={slide.approved} />
                <button
                  onClick={() => setEditing(slide)}
                  className="text-xs text-gray-500 hover:text-orange-400 transition"
                >
                  {!isFormSlide(slide) ? '✏️' : slide.data.lecture ? '✏️ 표지 내용' : '✏️ 문제 사진'}
                </button>
              </div>
              {(slide.type === 'board-passage' || slide.type === 'passage') && slide.data.passage?.blankNote && (
                <p className="text-xs mt-1" style={{ color: '#FBBF24' }}>
                  {slide.data.passage.blankNote === 'inferred' ? '⚠ 원본에 빈칸이 없어 AI가 넣음' : '⚠ 빈칸 표시가 없습니다'}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* 미리보기 모달 */}
      {preview && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={() => setPreview(null)}>
          <div className="overflow-auto max-h-screen" onClick={e => e.stopPropagation()}>
            <SlideRenderer slide={preview} contiType={contiType} />
          </div>
        </div>
      )}

      {/* 편집 모달 */}
      {editing && (
        <SlideEditModal
          slide={editing}
          onClose={() => setEditing(null)}
          onUpdated={handleUpdated}
        />
      )}
    </div>
  );
}
