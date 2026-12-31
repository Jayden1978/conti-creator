// 콘티 PNG들을 ClassIn 전자칠판(.edb) 파일 하나로 묶는다 (브라우저에서 실행).
// 포맷은 edb-builder 스킬(SKILL.md 4장)의 검증된 규격을 그대로 옮긴 것이다. 상수를 임의로 바꾸지 말 것.
import template from './edb-template.json';

const K = 0.044091; // 종횡비 보정계수: H = W × (h/w) × K
const MAX_SPAN = 0xffffff; // 객체 길이 칸이 3바이트

export interface EdbImage {
  png: Uint8Array;
  width: number;
  height: number;
  /** 칠판 폭 기준 가로 위치와 폭 (0~1) */
  x: number;
  w: number;
  /** 다음 장과의 간격 (이 장 높이에 대한 비율) */
  gap?: number;
}

function decode(b64: string): Uint8Array<ArrayBuffer> {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function buildEdbDocument(images: EdbImage[]): { doc: Uint8Array<ArrayBuffer>; canvasUsed: number } {
  const head = decode(template.head);
  const bodyMeta = decode(template.body_meta);
  const thumbMeta = decode(template.thumb_meta);
  const thumbPng = decode(template.thumb_png);
  const extra = bodyMeta.length + 4 + thumbMeta.length + 4 + thumbPng.length;

  const doc = new Uint8Array(head.length + images.reduce((n, im) => n + extra + im.png.length, 0));
  const view = new DataView(doc.buffer);
  doc.set(head, 0);
  view.setUint16(2, images.length); // 객체 수

  let at = head.length;
  let y = 0;
  images.forEach((im, i) => {
    const span = extra + im.png.length;
    if (span > MAX_SPAN) throw new Error(`${i + 1}번째 장의 그림이 너무 큽니다.`);
    const h = im.w * K * (im.height / im.width);
    doc.set(bodyMeta, at);
    doc[at + 2] = (span >> 16) & 0xff;
    doc[at + 3] = (span >> 8) & 0xff;
    doc[at + 4] = span & 0xff;
    doc[at + 5] = 0x28;
    view.setUint16(at + 6, i);
    view.setUint32(at + 8, i);
    [0, 1, 1, im.x, y, im.w, h].forEach((v, n) => view.setFloat32(at + 16 + n * 4, v));
    let p = at + bodyMeta.length;
    view.setUint32(p, im.png.length); p += 4;
    doc.set(im.png, p); p += im.png.length;
    doc.set(thumbMeta, p); p += thumbMeta.length;
    view.setUint32(p, thumbPng.length); p += 4;
    doc.set(thumbPng, p);
    at += span;
    y += h * (1 + (im.gap ?? 0));
  });
  return { doc, canvasUsed: y };
}

export async function buildEdb(images: EdbImage[]): Promise<Blob> {
  const { doc, canvasUsed } = buildEdbDocument(images);
  if (canvasUsed > 1) {
    throw new Error('칠판 한 파일(50쪽)에 다 들어가지 않습니다. 지문을 나눠서 콘티를 만들어 주세요.');
  }
  const stream = new Blob([doc]).stream().pipeThrough(new CompressionStream('gzip'));
  const gz = new Uint8Array(await new Response(stream).arrayBuffer());
  gz.fill(0, 4, 8); // 수정 시각 0
  gz[9] = 0x13; // ClassIn이 쓰는 OS 바이트
  return new Blob([decode(template.container_hdr), gz], { type: 'application/octet-stream' });
}
