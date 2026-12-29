-- 비밀번호를 바꾸면 그 전에 발급된 로그인 토큰을 모두 거절한다 (다른 기기도 로그아웃).
ALTER TABLE "User" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);
