import type { SlideData } from '@/lib/types';

// 정규 콘티 앞부분 세 장 (1080×600). 칠판에 바로 올라가므로 배경은 투명하다.
const KO = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const YELLOW = '#F9BD10';

function Row({ label, value, color = '#fff', h }: { label: string; value: string; color?: string; h: number }) {
  return (
    <div style={{ minHeight: h, fontSize: 21, lineHeight: 1.4, color, whiteSpace: 'pre-wrap', wordBreak: 'keep-all', overflowWrap: 'anywhere' }}>
      {value.trim() && `${label} : ${value}`}
    </div>
  );
}

export function LectureCover({ data, baseStyle }: { data: SlideData; baseStyle: React.CSSProperties }) {
  const l = data.lecture!;
  const small: React.CSSProperties = { fontSize: 16, lineHeight: '20px', whiteSpace: 'pre-wrap', wordBreak: 'keep-all', overflowWrap: 'anywhere' };
  return (
    <div style={{ ...baseStyle, background: 'transparent', fontFamily: KO, color: '#fff', textAlign: 'left' }}>
      <div style={{ position: 'absolute', left: 6, top: 18, width: 526 }}>
        <Row label="강의명" value={l.name} color={YELLOW} h={60} />
        <Row label="강의시간" value={l.time} color="#FF9B9E" h={72} />
        <Row label="강의 목표" value={l.goal} h={56} />
        <Row label="수업자료" value={l.material} h={50} />
        <Row label="과제구성" value={l.homework} h={62} />
        <div style={{ display: 'flex', alignItems: 'center', minHeight: 56 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/cover/notice.png" alt="" style={{ width: 51, height: 55, flexShrink: 0 }} />
          <div style={{ marginLeft: 3, flexShrink: 0 }}>
            <div style={{ fontSize: 28.5, lineHeight: '38px', whiteSpace: 'nowrap' }}>중요 공지사항</div>
            <div style={{ height: 2, background: '#FF6E00' }} />
          </div>
          <div style={{ ...small, marginLeft: 15 }}>{l.notice}</div>
        </div>
        <div style={{ ...small, color: YELLOW, marginTop: 40 }}>{l.reminder}</div>
      </div>

      <div style={{ position: 'absolute', left: 540, top: 7, width: 434, height: 454, boxSizing: 'border-box', border: '4px solid #00D7D1', borderRadius: 3, background: '#0d0d0d' }}>
        <div style={{ position: 'absolute', left: 33, top: 54, width: 380, fontSize: 44, lineHeight: '60px', color: '#CDD1D3', whiteSpace: 'nowrap', overflow: 'hidden' }}>{l.slogan}</div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/cover/universities.png" alt="" style={{ position: 'absolute', left: 33, top: 152, width: 361, height: 241, maxWidth: 'none' }} />
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/cover/teacher.png" alt="" style={{ position: 'absolute', left: 587, top: 473, width: 90, height: 86 }} />
      <div style={{ ...small, position: 'absolute', left: 732, top: 474, width: 330, color: YELLOW }}>{l.profile}</div>
    </div>
  );
}

/** 학습 피드백 · 공통문제 풀이: 노란 제목만 두고 나머지는 판서 공간. 문제 사진은 왼쪽에 놓고 길면 아래로 늘린다 */
export function TitleBoard({ data, baseStyle, problem }: { data: SlideData; baseStyle: React.CSSProperties; problem?: boolean }) {
  const images = data.problemImages ?? [];
  const frame: React.CSSProperties = { width: 433, boxSizing: 'border-box', border: '5px solid #FF6E00', borderRadius: 3, marginBottom: 14 };
  return (
    <div style={{ ...baseStyle, height: 'auto', minHeight: baseStyle.height, background: 'transparent', fontFamily: KO, textAlign: 'left', padding: '10px 0 10px 3px', boxSizing: 'border-box' }}>
      <div style={{ fontSize: 42, lineHeight: '56px', color: YELLOW, paddingLeft: 3, marginBottom: 2 }}>{data.title}</div>
      {problem && !images.length && <div style={{ ...frame, height: 510, marginBottom: 0 }} />}
      {problem && images.map((src, i) => (
        <div key={i} style={{ ...frame, background: '#fff' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt="" style={{ display: 'block', width: '100%', height: 'auto' }} />
        </div>
      ))}
    </div>
  );
}
