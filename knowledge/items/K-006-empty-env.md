---
id: K-006
title: 빈 환경변수는 '없음'으로 다룬다
status: active
keys: empty-env
audience: 작업, 검토
enforced_by: 문서
created: 2026-12-14
---

## 상황
`.env`에 `BACKFILL_FROM=`처럼 값 없이 적힌 변수가 빈 문자열로 읽혀 잘못 해석됐다.

## 규칙
- 환경변수는 `process.env.X || 기본값`처럼 빈 문자열도 기본값으로 떨어지게 읽는다 (`??`만 쓰지 않는다).
- 숫자 변수는 변환 뒤 유효성까지 확인한다.

## 근거
- `BACKFILL_FROM=` → `|| null`로 수정
- `POLL_INTERVAL_SEC=`는 아직 고치지 않았다 (알려진 한계)
