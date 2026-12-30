/**
 * app.json 위에 빌드 종류별 차이만 덮는다.
 *
 * APP_VARIANT=development (eas.json 의 preview-dev) → 「PQMS dev」 앱
 *   - 앱 ID 가 달라(kr.co.pqms.app.dev) 운영 앱과 한 폰에 따로 설치된다
 *   - 아이콘에 DEV 띠가 붙는다
 *   - 푸시는 운영 서버에서만 보내므로 Firebase(google-services.json)를 넣지 않는다
 * 그 밖의 빌드(운영 스토어·preview·Expo Go)는 app.json 그대로다.
 */
module.exports = ({ config }) => {
  const isDev = process.env.APP_VARIANT === "development";
  if (!isDev) return { ...config, extra: { ...config.extra, appVariant: "production" } };

  const { googleServicesFile: _noFirebase, ...android } = config.android;
  return {
    ...config,
    name: "PQMS dev",
    scheme: "pqms-dev",
    icon: "./assets/dev/icon.png",
    ios: { ...config.ios, bundleIdentifier: "kr.co.pqms.app.dev" },
    android: {
      ...android,
      package: "kr.co.pqms.app.dev",
      adaptiveIcon: {
        ...android.adaptiveIcon,
        foregroundImage: "./assets/dev/android-icon-foreground.png",
      },
    },
    extra: { ...config.extra, appVariant: "development" },
  };
};
