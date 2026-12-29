# PQMS 모바일 앱

Expo(React Native)로 만드는 PQMS 휴대폰 앱입니다. 안드로이드를 먼저 출시하고, 같은 코드로 아이폰 앱을 냅니다.

웹과 React 버전이 달라 yarn 워크스페이스에 넣지 않았습니다. **이 폴더에서 npm 으로 따로 설치**합니다.

```bash
cd apps/mobile
npm install
npm start          # QR 코드가 나오면 휴대폰의 Expo Go 앱으로 스캔
npm run web        # 휴대폰 없이 PC 브라우저로 보기
npm run typecheck
```

- 휴대폰과 PC 가 같은 와이파이에 있어야 합니다.
- 패키지를 추가할 때는 `npx expo install <이름>` 을 씁니다(Expo 버전에 맞는 버전을 골라 줍니다).
- 이 폴더만 바뀐 커밋은 dev·운영 배포를 실행하지 않습니다.

## 화면과 규칙

- 색과 상태 표시는 웹(`apps/frontend/src/app/globals.css`)과 같게 맞추고, 배치와 크기는 휴대폰에 맞춥니다(본문 14~16, 누르는 곳은 높이 44 이상). 앱에서 쓰는 값은 `src/theme.ts` 에 있습니다.
- `src/shared` 는 웹의 상태 판정·검색 코드를 복사한 것입니다. 직접 고치지 말고, 웹을 고친 뒤 `npm run sync:shared` 로 맞춥니다. 어긋나면 `npm run typecheck` 가 실패합니다.

- `src/generated` 는 자동으로 만든 지도 파일입니다. 좌표·색 규칙은 `npm run sync:shared`(웹 `KoreaMap.tsx` 에서 추출), 시·도 경계는 `npm run build:map` 으로 다시 만듭니다.
- 화면 이동은 Expo Router 입니다. `src/app` 의 파일 하나가 화면 하나이고(`(tabs)` 아래 탭의 현장·지도·알람·내 정보, `devices/[id].tsx` 장비 상세·이력), 화면 내용은 `src/*Screen.tsx` 에 있습니다.

## PC 화면의 안드로이드 에뮬레이터로 개발

안드로이드 SDK(명령줄 도구)와 가상 폰 `PQMS_Pixel` 이 설치되어 있습니다 (`%LOCALAPPDATA%\Android\Sdk`).

```bash
emulator -avd PQMS_Pixel      # 가상 폰 켜기 (창이 뜸, 부팅 1분 정도)
npm run emulator              # 앱을 가상 폰의 Expo Go 로 열기. 코드를 고치면 바로 바뀐다
```

- `npm run emulator` 는 USB 연결처럼 PC 와 가상 폰을 직접 잇는다(`--localhost`). 와이파이 주소로 열면 Windows 방화벽에 막혀 "Failed to download remote update" 가 난다.
- 앱에서 "서버에 연결할 수 없습니다" 가 나오면 가상 폰이 와이파이(AndroidWifi)에 안 붙은 경우가 많다. 상단에 와이파이 아이콘이 없으면:
  `adb shell cmd wifi connect-network AndroidWifi open`
- 붙을 서버는 `apps/mobile/.env.local` 의 `EXPO_PUBLIC_WEB_ORIGIN` 으로 정한다(git 에 안 올라감). 예: `https://app-dev.pqms.co.kr`. 지우면 내 PC 백엔드(4000)로 붙는다.

## 로컬 서버에 연결

저장소 폴더에서 `yarn dev` 로 백엔드(4000)를 켭니다. 브라우저로 볼 때는 `apps/backend/.env.development` 의 `FRONTEND_ORIGIN` 에 `http://localhost:8081` 이 있어야 합니다.

## 폰에 설치 (APK)

```
npx eas-cli@latest login
npx eas-cli@latest build -p android --profile preview-dev   # dev 서버용
npx eas-cli@latest build -p android --profile preview       # 운영 서버용
```

빌드가 끝나면 나오는 링크를 폰에서 열어 설치합니다.

## Play 스토어 (내부 테스트)

앱 ID `kr.co.pqms.app` 은 처음 올린 뒤 바꿀 수 없습니다.

1. 스토어용 빌드(AAB, 운영 서버, 버전 번호 자동 증가)

   ```
   npx eas-cli@latest build -p android --profile production
   ```

2. 처음 한 번은 Play Console 에서 직접 올립니다: 앱 만들기 → 테스트 → 내부 테스트 → 새 버전 만들기 → 빌드 페이지에서 받은 `.aab` 업로드. 테스터 탭에 설치할 사람의 Google 계정 이메일을 넣습니다.
3. 두 번째부터는 명령 하나로 올립니다. Google Cloud 에서 서비스 계정을 만들어 Play Console(사용자 및 권한)에 앱 출시 권한을 주고, 받은 JSON 키를 이 폴더에 `play-service-account.json` 으로 둡니다(git 에 안 올라감).

   ```
   npx eas-cli@latest submit -p android --profile production --latest
   ```

   내부 테스트 트랙에 초안으로 올라갑니다. Play Console 에서 「출시 검토 → 출시」를 누르면 테스터에게 갑니다.
