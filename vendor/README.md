# vendor — 로컬 번들

## xlsx.full.min.js

- 패키지: SheetJS Community Edition (`xlsx`) **0.20.3**
- 배포본: https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js
- 라이선스: Apache-2.0
- 용도: 브라우저에서 `.xlsx` / `.xls`(BIFF8) 파일을 읽어 표로 변환
- 원칙: **CDN에서 실시간으로 불러오지 않습니다.** 이 파일을 저장소에 함께 두고
  `index.html`이 상대 경로(`vendor/xlsx.full.min.js`)로 로드하므로
  `file://` 오프라인·사내망에서도 동작하고, 외부 네트워크 요청이 0건입니다.
- 갱신 방법: 위 URL에서 새 버전을 받아 파일을 교체하고 이 문서의 버전을 고칩니다.
