-- HMI 화면 비밀번호 (숫자 4자리). HMI 가 설정 스냅샷과 변경 이벤트로 알려 준다. 관리자 화면에서만 보인다.
ALTER TABLE "InstallationDeviceSettings" ADD COLUMN "hmiPassword" VARCHAR(8);
