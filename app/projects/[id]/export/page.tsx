'use client';

import { use, useEffect, useRef, useState } from 'react';
import SlideRenderer from '@/components/SlideRenderer';
import StepProgress from '@/components/StepProgress';
import Link from 'next/link';
import type { SlideItem } from '@/lib/types';
import { contiTypeLabel, REGULAR_B } from '@/lib/contiType';
import { isEmptyBoard } from '@/lib/fillBoardQuestions';
import { buildEdb, type EdbImage } from '@/lib/edb';

export default function ExportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [slides, setSlides] = useState<SlideItem[]>([]);
  const [project, setProject] = useState<{ name: string; grade: string; topic: string; contiType: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [pngLoading, setPngLoading] = useState(false);
  const [edbLoading, setEdbLoading] = useState(false);
  const slideRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    fetch(`/api/projects/${id}`)
      .then(r => r.json())
      .then(p => {
        setProject(p);
        setSlides(p.slides || []);
        setLoading(false);
      });
  }, [id]);

  const handlePrint = () => window.print();

  const SLIDE_TYPE_LABELS: Record<SlideItem['type'], string> = {
    'cover': '표지',
    'feedback': '학습피드백',
    'assignment-feedback': '과제피드백',
    'common-qa': '공통문제',
    'objectives': '학습목표',
    'vocabulary': '어휘',
    'passage': '통지문',
    'grammar': '어법정리',
    'exercise': '연습문제',
    'ox-quiz': '독해OX',
    'ox-answer': '독해OX답지',
    'grammar-quiz': '어법퀴즈',
    'grammar-answer': '어법퀴즈답지',
    'grammar-chain': '꼬리질문체인',
    'summary': '정리',
    'micro-feedback': '수업되돌아보기',
    'reading-activity': '독해질문',
    'reading-answer': '독해질문정답',
    'line-english': '문장별지문',
    'line-english-tail': '꼬리질문',
    'interactive-act': 'Step2활동',
    'interactive-answer': 'Step2모범답안',
    'board-passage': '지문칠판',
    'board-questions': '질문칠판',
    'custom': '슬라이드',
  };

  const handleDownloadPng = async () => {
    setPngLoading(true);
    try {
      const html2canvas = (await import('html2canvas')).default;
      const JSZip = (await import('jszip')).default;
      const projectName = project?.name ?? '콘티';
      const zip = new JSZip();

      for (let i = 0; i < slideRefs.current.length; i++) {
        const el = slideRefs.current[i];
        if (!el) continue;
        const canvas = await withTextFix(slides[i], () => html2canvas(el, { scale: slides[i].type === 'common-qa' ? 3 : 2, useCORS: true, backgroundColor: null }));
        const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), 'image/png'));
        const label = SLIDE_TYPE_LABELS[slides[i]?.type] ?? '슬라이드';
        const num = String(i + 1).padStart(String(slideRefs.current.length).length < 2 ? 2 : String(slideRefs.current.length).length, '0');
        // 정규 B유형은 모범답안이 수업 화면에 섞이지 않게 폴더를 나눈다
        const isAnswer = project?.contiType === REGULAR_B && slides[i]?.type === 'interactive-answer';
        zip.file(isAnswer ? `모범답안/${projectName}_${num}_모범답안.png` : `${projectName}_${num}_${label}.png`, blob);
      }

      const content = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(content);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${projectName}_슬라이드.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert('PNG 저장 중 오류가 발생했습니다: ' + e);
    } finally {
      setPngLoading(false);
    }
  };

  // Tailwind 기본값(img를 block으로)이 html2canvas의 글자 높이 측정용 img에도 걸려 저장된 글자가 아래로 밀린다.
  // 측정용 img만 되돌려 네모·빈칸 줄과 글자가 어긋나지 않게 한다. A유형 지문·내신용 저장 결과는 바꾸지 않는다.
  const withTextFix = async <T,>(slide: SlideItem, run: () => Promise<T>): Promise<T> => {
    const isNewLayout = project?.contiType === REGULAR_B || !!slide.data.lecture || slide.data.variant === 'board';
    if (!isNewLayout) return run();
    const style = document.createElement('style');
    style.textContent = 'body > div[style*="visibility: hidden"] > img { display: inline !important; }';
    document.head.appendChild(style);
    try { return await run(); } finally { style.remove(); }
  };

  // 수업용 EDB: 모범답안은 빼고 칠판에 띄울 장만 한 파일로 묶는다
  const handleDownloadEdb = async () => {
    if (slides.some(isEmptyBoard) && !confirm('질문이 비어 있는 칠판이 있습니다. 그대로 저장할까요?')) return;
    setEdbLoading(true);
    try {
      const html2canvas = (await import('html2canvas')).default;
      const images: EdbImage[] = [];
      for (let i = 0; i < slides.length; i++) {
        const el = slideRefs.current[i];
        if (!el || slides[i].type === 'interactive-answer') continue;
        const isBoard = slides[i].type.startsWith('board-');
        const canvas = await withTextFix(slides[i], () => html2canvas(el, { scale: isBoard || slides[i].type === 'common-qa' ? 3 : 2, useCORS: true, backgroundColor: null }));
        const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), 'image/png'));
        const wide = canvas.width > canvas.height;
        images.push({
          png: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height,
          ...(isBoard ? { x: 0.001, w: 0.998, gap: 0.03 } : { x: 0.02, w: wide ? 0.96 : 0.48, gap: 0.03 }),
        });
      }
      const url = URL.createObjectURL(await buildEdb(images));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project?.name ?? '콘티'}_수업용.edb`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert('EDB 저장 중 오류가 발생했습니다: ' + e);
    } finally {
      setEdbLoading(false);
    }
  };

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: '#1a1a1a' }}>
      <p className="text-gray-400">불러오는 중...</p>
    </div>
  );

  return (
    <div className="min-h-screen" style={{ background: '#1a1a1a' }}>
      <div className="max-w-5xl mx-auto p-6 print:p-0">
        <div className="print:hidden mb-6">
          <StepProgress currentStep={3} />
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold text-white">{project?.name}</h1>
              <p className="text-gray-400 text-sm">{project?.grade} · {project?.topic} · {contiTypeLabel(project?.contiType)}</p>
            </div>
            <div className="flex gap-3">
              <Link
                href={`/projects/${id}/slides`}
                className="text-gray-300 px-4 py-2 rounded-lg transition text-sm hover:text-white"
                style={{ border: '1px solid #444', background: '#2a2a2a' }}
              >
                슬라이드 보기
              </Link>
              {project?.contiType === REGULAR_B && (
                <button
                  onClick={handleDownloadEdb}
                  disabled={edbLoading}
                  className="text-white px-4 py-2 rounded-lg transition text-sm disabled:opacity-50 hover:opacity-90"
                  style={{ background: '#16a34a' }}
                  title="모범답안은 빼고 ClassIn 칠판 파일로 저장합니다"
                >
                  {edbLoading ? 'EDB 저장 중...' : '수업용 EDB 저장'}
                </button>
              )}
              <button
                onClick={handleDownloadPng}
                disabled={pngLoading}
                className="text-white px-4 py-2 rounded-lg transition text-sm disabled:opacity-50 hover:opacity-90"
                style={{ background: '#7c3aed' }}
              >
                {pngLoading ? 'PNG 저장 중...' : 'PNG 저장'}
              </button>
              <button
                onClick={handlePrint}
                className="text-white px-4 py-2 rounded-lg transition text-sm hover:opacity-90"
                style={{ background: '#F97316' }}
              >
                PDF 저장
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-8">
          {slides.map((slide, i) => (
            <div key={slide.id} className="flex justify-center">
              <div ref={el => { slideRefs.current[i] = el; }}>
                <SlideRenderer slide={slide} contiType={project?.contiType} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
