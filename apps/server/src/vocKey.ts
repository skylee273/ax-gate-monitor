/**
 * 화면 VOC 피드의 식별 키. 원본 VOC_NO를 그대로 내보내지 않고, 접수 시각(epoch ms)과 번호를 묶어 한 방향 해시한 앞 12자리를 쓴다.
 * 같은 VOC는 스냅샷이 바뀌어도 같은 키 → 화면이 새 글을 알아본다. 서버 내부(MappedVoc.id)는 원본 번호 그대로 둔다.
 */
import { createHash } from 'node:crypto';

export function vocFeedKey(t: number, vocNo: string): string {
  return 'v' + createHash('sha256').update(`${t}|${vocNo}`).digest('hex').slice(0, 12);
}
