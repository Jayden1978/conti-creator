export interface ChainQuestionItem {
  number: number;
  label: string;
  tag: string;
  steps: string[];
  correct: boolean;
  fix?: string;
}

/** 정규 콘티 표지에 적는 강의 안내 */
export interface LectureInfo {
  name: string; time: string; goal: string; material: string; homework: string;
  notice: string; reminder: string; slogan: string; profile: string;
}

export interface SlideData {
  lecture?: LectureInfo;
  /** 'board': 제목만 두고 나머지는 판서 공간으로 비운 장 */
  variant?: string;
  /** 공통문제 풀이에 넣은 문제 사진 (data URL) */
  problemImages?: string[];
  title?: string;
  subtitle?: string;
  content?: string;
  items?: string[];
  columns?: { title: string; content: string }[];
  vocabulary?: { word: string; meaning: string; example?: string }[];
  passage?: {
    text: string; source?: string; questionNumber?: number; questionType?: string; underlinedText?: string;
    /** 발문 원문 (정규수업용) */
    stem?: string;
    /** 지문 아래 각주 원문 (예: "*verbatim: 글자 그대로") */
    footnotes?: string[];
    /** 원본에 빈칸 표시가 없어 AI가 자리를 찾아 넣음(inferred) / 찾지 못함(missing) */
    blankNote?: 'inferred' | 'missing';
    /** 정규수업용 Step 2에서 해석시킬 부분 — 지문에 점선 밑줄 */
    dashedText?: string;
    /** 정규수업용 Step 2에서 의미를 추론시킬 문장 — 지문에 노란 밑줄 */
    highlightText?: string;
    /** 지문 위에 달아 줄 어휘 뜻 (정규수업용) */
    glosses?: { word: string; meaning: string }[];
  };
  /** 정규수업용 Step 2 Interactive Act 질문·모범답안 */
  interactiveQuestions?: { question: string; answer: string; emphasis?: boolean }[];
  interactiveKind?: 'reading' | 'grammar';
  /** 정규 B유형 질문 장: 지문을 다시 보여 주며 네모 칠 연결어 (순서 배열) */
  connectors?: string[];
  /** 모범답안 장에 띄울 확인 안내 (AI 풀이가 엇갈린 경우 등) */
  answerWarning?: string;
  correctChoice?: string;
  choices?: string[];
  questions?: { number: number; question: string; options?: string[]; answer?: string }[];
  oxQuestions?: { number: number; statement: string; answer: 'O' | 'X'; explanation?: string }[];
  grammarQuestions?: { number: number; sentence: string; optionA: string; optionB: string; answer: 'A' | 'B'; grammarType?: string; explanation?: string }[];
  chainQuestions?: ChainQuestionItem[];
  lineEnglishSentences?: { number: number; text: string }[];
  lineEnglishPair?: {
    prevNumber: number;
    prevText: string;
    nextNumber: number;
    nextText: string;
    index: number;
    total: number;
  };
  note?: string;
  mainQuestion?: string;
  subQuestions?: string[];
  answers?: string[];
  className?: string;
  classDay?: string;
  meta?: string;
  bgColor?: string;
  subtitleColor?: string;
  subtitleSize?: number;
  titleColor?: string;
  titleSize?: number;
}

export interface SlideItem {
  id: string;
  projectId: string;
  order: number;
  type: 'cover' | 'feedback' | 'assignment-feedback' | 'common-qa' | 'objectives' | 'vocabulary' | 'passage' | 'grammar' | 'exercise' | 'ox-quiz' | 'ox-answer' | 'grammar-quiz' | 'grammar-answer' | 'grammar-chain' | 'summary' | 'micro-feedback' | 'reading-activity' | 'reading-answer' | 'line-english' | 'line-english-tail' | 'interactive-act' | 'interactive-answer' | 'board-passage' | 'board-questions' | 'custom';
  layout: 'title-only' | 'title-content' | 'two-column' | 'list' | 'card-grid' | 'passage' | 'exercise';
  data: SlideData;
  approved: boolean;
}

export interface ProjectItem {
  id: string;
  name: string;
  subject: string;
  grade: string;
  topic: string;
  status: 'analyze' | 'slides' | 'export';
  slideCount: number;
  createdAt: string;
}

export interface MinutesItemData {
  title?: string;
  content?: string;
  task?: string;
  owner?: string;
  dueDate?: string;
  items?: string[];
}

export interface MinutesItem {
  id: string;
  meetingId: string;
  order: number;
  type: 'agenda' | 'discussion' | 'decision' | 'action-item' | 'note';
  data: MinutesItemData;
  done: boolean;
}

export interface MeetingItem {
  id: string;
  name: string;
  department: string;
  meetingType: string;
  topic: string;
  date: string;
  attendees: string;
  status: 'record' | 'items' | 'export';
  itemCount: number;
  createdAt: string;
}
