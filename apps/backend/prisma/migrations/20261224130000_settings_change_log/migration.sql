-- 설정 변경 이력: 누가(관제 사용자) / 어떤 경로로(관제 명령 · 관제 외) / 무엇을 전→후로 바꿨는지.
CREATE TABLE "SettingsChangeLog" (
    "id" SERIAL NOT NULL,
    "installationId" TEXT NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" VARCHAR(16) NOT NULL,
    "actor" VARCHAR(64),
    "commandId" TEXT,
    "changes" JSONB NOT NULL,

    CONSTRAINT "SettingsChangeLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SettingsChangeLog_installationId_detectedAt_idx" ON "SettingsChangeLog"("installationId", "detectedAt");

ALTER TABLE "SettingsChangeLog" ADD CONSTRAINT "SettingsChangeLog_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "Installation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
