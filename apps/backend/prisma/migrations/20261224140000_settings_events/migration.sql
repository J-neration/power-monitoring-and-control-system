-- HMI 설정 변경 이벤트 (POST /receiver/settings-events): 마지막으로 받은 번호, 실제 변경 시각, 누락 설명.
ALTER TABLE "Installation" ADD COLUMN "settingsEventSeq" INTEGER;

ALTER TABLE "SettingsChangeLog" ADD COLUMN "changedAt" TIMESTAMP(3);
ALTER TABLE "SettingsChangeLog" ADD COLUMN "note" VARCHAR(200);
