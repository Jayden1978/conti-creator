// DB에는 예전부터 '정규수업용'으로 저장돼 있어 A유형의 저장값은 그대로 두고 화면 이름만 바꾼다.
export const REGULAR_A = '정규수업용';
export const REGULAR_B = '정규수업용B';
export const NAESHIN = '내신대비용';

export const CONTI_TYPES: { value: string; label: string; desc: string }[] = [
  { value: REGULAR_A, label: '정규 A유형', desc: '세로 한 단, Step 1·Step 2' },
  { value: REGULAR_B, label: '정규 B유형', desc: '좌우 두 칸 칠판, 유형별 질문, EDB 저장' },
  { value: NAESHIN, label: '내신대비용', desc: '단어·독해·어법 퀴즈' },
];

export function contiTypeLabel(value: string | undefined | null): string {
  return CONTI_TYPES.find((t) => t.value === value)?.label ?? value ?? '';
}
