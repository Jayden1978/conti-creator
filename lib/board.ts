// 정규 B유형 칠판에서 화면과 생성기가 함께 쓰는 글자 처리

/** 순서 배열 지문을 주어진 글과 (A)(B)(C)로 나눈다. 세 단락이 다 없으면 null */
export function splitOrdering(text: string): { intro: string; sections: { label: string; text: string }[] } | null {
  const a = text.indexOf('(A)');
  const b = a < 0 ? -1 : text.indexOf('(B)', a);
  const c = b < 0 ? -1 : text.indexOf('(C)', b);
  if (c < 0) return null;
  return {
    intro: text.slice(0, a).trim(),
    sections: [
      { label: 'A', text: text.slice(a + 3, b).trim() },
      { label: 'B', text: text.slice(b + 3, c).trim() },
      { label: 'C', text: text.slice(c + 3).trim() },
    ],
  };
}

/** 번호 원 바로 뒤의 밑줄 구간(앞 공백 포함). "to"로 시작하면 다음 낱말까지 */
export function markedPhraseAfter(text: string, circleIndex: number): string {
  const rest = text.slice(circleIndex + 1);
  return rest.match(/^\s*to\s+[A-Za-z][\w'’-]*/i)?.[0] ?? rest.match(/^\s*[A-Za-z][\w'’-]*/)?.[0] ?? '';
}

const LABELS: [RegExp, string][] = [
  [/함의|함축/, '함축의미'], [/어휘|낱말/, '어휘 판단'], [/어법/, '어법 판단'], [/요약/, '요약문'], [/빈칸/, '빈칸추론'],
  [/순서/, '순서 배열'], [/삽입/, '문장 삽입'], [/무관|관계\s*없/, '무관한 문장'], [/목적/, '글의 목적'], [/심경/, '심경'],
  [/주장/, '주장문'], [/요지/, '요지'], [/주제/, '주제'], [/제목/, '제목'], [/지칭/, '지칭 추론'],
];
export function boardTypeLabel(questionType: string): string {
  return LABELS.find(([re]) => re.test(questionType))?.[1] ?? questionType.slice(0, 12);
}
