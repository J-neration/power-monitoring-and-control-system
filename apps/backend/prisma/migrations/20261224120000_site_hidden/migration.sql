-- 관리자가 숨긴 현장: 대시보드·현장 목록·알람에서 뺀다 (현장관리 화면에서만 보임).
ALTER TABLE "Site" ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false;
