# Close-Bell Agent Pipeline

국내주식(`KR`), 미국주식(`US`), 대표 코인(`CRYPTO`)의 **확정 마감 일봉**을 자동 분석해, 다음날 참고할 **조건 충족 관심 후보(2트랙: 추세 추종 + 저점 반등)**, **매도·주의 점검(`CAUTION`)**, **시장 파도·서퍼 시각화**, **30거래일 가상 검증(Paper Test)** 결과를 보여주는 정적 웹 대시보드입니다.

> ※ 본 대시보드는 과거 마감 차트 기반의 조건 충족 후보 조회 및 가상 검증(Paper Test) 시뮬레이션 전용이며, 특정 종목·자산에 대한 매수·매도 추천이나 수익을 보장하지 않습니다.

## 주요 기능
- **4개 시장 탭:** `ALL` / `KR 국내` / `US 미국` / `CRYPTO 코인`
- **2트랙 관심 후보 + 실시간 필터 토글:**
  - Track A (`TREND`): 5/20일선 정배열, 거래량 유지, RSI(14)≤70, 윗꼬리 종가 위치(상위 40%) 필터
  - Track B (`BOUNCE`): RSI≤35 또는 볼린저 하단 / 20일선 -5% 이격 + 양봉 반전 + 장기 지지
  - 시장 지수 필터(`069500.KS` / `SPY` / `BTC-USD` 20일선 기준)
- **8비트 레트로 파도 & 서퍼 캔버스:** 변동성(파도 높이), 단·중·장 추세(조류), 평균 RSI(서퍼 위치)를 실시간 시각화

## 로컬 실행
```bash
pip install -r requirements.txt
python fetch_and_analyze.py
```
생성 후 `index.html`을 VS Code **Live Server (`Go Live`)**로 열면 상대 경로(`./data/market_signals.json`)로 바로 동작합니다.

## GitHub Pages 무료 배포 & 자동 갱신
1. 이 `stock-close-pipeline/` 폴더의 내용물을 독립 **GitHub Public 저장소**에 푸시합니다. (`.gitignore`가 5MB 원본 이미지를 제외하고 경량 `assets/surfer_atlas.png`만 포함합니다.)
2. 저장소의 **Settings → Pages → Build and deployment**에서 Source를 **Deploy from a branch**, Branch를 `main` / `/ (root)`로 설정하고 저장합니다.
3. **Settings → Actions → General → Workflow permissions**에서 **Read and write permissions**를 확인합니다.
4. `.github/workflows/update-signals.yml`이 아래 스케줄로 자동 실행되어 `data/market_signals.json`을 갱신합니다.
   - 평일 KST **16:15** (국장 마감 후)
   - 매일 KST **09:15** (미장·코인 마감 후)
   - 필요 시 GitHub **Actions → Update Market Signals → Run workflow**로 수동 실행 가능
