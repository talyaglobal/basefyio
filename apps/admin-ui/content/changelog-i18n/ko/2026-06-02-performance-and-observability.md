---
date: 2026-06-02
slug: performance-and-observability
title: 더 빨라진 CLI, 복원력 있는 프로비저닝, 전체 관측 대시보드
kind: improvement
version: v1.2.1
summary: 코드 분할로 CLI가 거의 즉시 시작되고, Keycloak realm 생성은 자동으로 재시도하며, 관리 패널에는 이제 Google Search Console, Google Analytics, Stripe 매출, 설정 가능한 이메일 보고서가 포함됩니다.
---

## CLI 성능

지연 모듈 로딩과 코드 분할 덕분에 이제 모든 `bf` 명령이 80ms 안에 시작됩니다. `bf login` 중에는 모듈을 가져오는 동시에 브라우저가 열리므로 출력이 더 빨리 보입니다.

## Keycloak 복원력

프로젝트를 생성할 때 이제 데이터베이스를 프로비저닝하기 전에 Keycloak 상태를 먼저 검사합니다. Keycloak에 일시적인 문제가 생기면 지수 백오프로 realm 생성을 최대 3번 재시도합니다. 오류 메시지에는 일반적인 "Failed to provision authentication realm" 대신 실제 근본 원인이 포함됩니다.

## 관리 관측 기능

관리 패널에 네 개의 새 탭이 추가되었습니다:

- **Search Console** — 클릭수, 노출수, CTR, 평균 게재 순위, 인기 검색어, 인기 페이지, 기기 및 국가별 분석
- **Analytics (GA4)** — 세션, 사용자, 페이지 조회수, 이탈률, 평균 체류 시간, 인기 페이지, 트래픽 소스, 기기 및 국가 차트
- **Stripe** — 매출(순액/총액/수수료), MRR, 활성 구독, 최근 청구, PDF 링크가 있는 청구서
- **이메일 보고서** — 내용을 선택할 수 있는(사용자, 프로젝트, 팀, Search Console, Analytics, Stripe) 일간/주간/월간/연간 자동 요약 설정

## 대시보드

- 헤더와 모든 페이지의 "모든 팀" 보기
- 팀 페이지의 멤버별 프로젝트 수 배지
- 모든 대시보드의 글래스모피즘 통계 카드
