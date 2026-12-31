'use client';

// 강의 안내 표지·공통문제 장을 입력칸으로 바로 고친다
import { useEffect, useRef, useState } from 'react';
import { LECTURE_FIELDS } from '@/lib/lecture';
import type { LectureInfo, SlideData, SlideItem } from '@/lib/types';

const MAX_IMAGES = 4;
const MAX_TOTAL = 2_800_000; // 서버가 한 번에 받는 크기(4.5MB) 안에 들도록

async function shrink(file: Blob): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1300 / bmp.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL('image/png');
  return png.length < 600_000 ? png : canvas.toDataURL('image/jpeg', 0.85);
}

export default function LectureForm({ slide, onChange, onSaved }: {
  slide: SlideItem; onChange: (data: SlideData) => void; onSaved: (slide: SlideItem) => void;
}) {
  const data = slide.data;
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  const images = data.problemImages ?? [];
  const update = (next: SlideData) => { setState('idle'); onChange(next); };

  const addImages = async (files: Blob[]) => {
    setError('');
    const pics = files.filter((f) => f.type.startsWith('image/'));
    if (!pics.length) return;
    try {
      const next = [...images, ...(await Promise.all(pics.map(shrink)))];
      if (next.length > MAX_IMAGES) return setError(`사진은 ${MAX_IMAGES}장까지 넣을 수 있습니다.`);
      if (next.reduce((n, s) => n + s.length, 0) > MAX_TOTAL) return setError('사진 용량이 너무 큽니다. 문제 부분만 잘라서 넣어 주세요.');
      update({ ...data, problemImages: next });
    } catch {
      setError('이 사진은 읽을 수 없습니다. PNG나 JPG로 넣어 주세요.');
    }
  };

  // 캡처한 문제를 Ctrl/Cmd+V로 바로 붙여넣기
  const addRef = useRef(addImages);
  useEffect(() => { addRef.current = addImages; });
  const isProblem = !data.lecture;
  useEffect(() => {
    if (!isProblem) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) { e.preventDefault(); addRef.current(files); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isProblem]);

  const save = async () => {
    setState('saving');
    setError('');
    try {
      const next = data.lecture ? { ...data, title: data.lecture.name } : data;
      const res = await fetch(`/api/slides/${slide.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: next }),
      });
      if (!res.ok) throw new Error();
      onSaved({ ...slide, data: next });
      setState('saved');
    } catch {
      setState('idle');
      setError('저장하지 못했습니다. 다시 눌러 주세요.');
    }
  };

  const inputCls = 'w-full rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:outline-none focus:ring-2 focus:ring-orange-500';
  const inputStyle = { background: '#2a2a2a', border: '1px solid #444' };

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <div className="flex-1 overflow-y-auto p-5 space-y-3">
        {data.lecture ? LECTURE_FIELDS.map(({ key, label, multiline, hint }) => {
          const props = {
            value: data.lecture![key], placeholder: hint, className: inputCls, style: inputStyle,
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
              update({ ...data, lecture: { ...data.lecture!, [key]: e.target.value } as LectureInfo }),
          };
          return (
            <label key={key} className="block">
              <span className="block text-xs text-gray-400 mb-1">{label}</span>
              {multiline ? <textarea rows={key === 'profile' ? 4 : 2} {...props} /> : <input type="text" {...props} />}
            </label>
          );
        }) : (
          <>
            <label
              className="block rounded-xl p-8 text-center text-sm text-gray-300 cursor-pointer hover:border-orange-500"
              style={{ border: '2px dashed #555', background: '#242424' }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); addImages([...e.dataTransfer.files]); }}
            >
              문제 사진을 끌어다 놓거나, 눌러서 고르세요.<br />
              캡처한 뒤 Ctrl+V(맥은 Cmd+V)로 바로 붙여넣어도 됩니다.
              <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { addImages([...(e.target.files ?? [])]); e.target.value = ''; }} />
            </label>
            {images.map((src, i) => (
              <div key={i} className="flex items-center gap-3 rounded-lg p-2" style={{ background: '#242424', border: '1px solid #333' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={`문제 ${i + 1}`} style={{ height: 64, maxWidth: 120, objectFit: 'contain', background: '#fff' }} />
                <span className="text-sm text-gray-300 flex-1">문제 {i + 1}</span>
                <button type="button" className="text-sm text-gray-400 hover:text-red-400 px-3" onClick={() => update({ ...data, problemImages: images.filter((_, k) => k !== i) })}>빼기</button>
              </div>
            ))}
          </>
        )}
      </div>
      <div className="flex items-center gap-3 p-4" style={{ borderTop: '1px solid #2a2a2a' }}>
        <span className="text-sm flex-1" style={{ color: error ? '#F87171' : '#4ADE80' }}>{error || (state === 'saved' ? '저장했습니다.' : '')}</span>
        <button type="button" onClick={save} disabled={state === 'saving'} className="text-white text-sm px-6 py-2 rounded-lg disabled:opacity-50 hover:opacity-90" style={{ background: '#F97316' }}>
          {state === 'saving' ? '저장 중...' : '저장'}
        </button>
      </div>
    </div>
  );
}
