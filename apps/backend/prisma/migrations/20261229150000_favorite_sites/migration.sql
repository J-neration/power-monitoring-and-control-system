-- 계정별 즐겨찾기(하트) 현장: 현장 목록 맨 위에 보인다
-- CreateTable
CREATE TABLE "FavoriteSite" (
    "userId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FavoriteSite_pkey" PRIMARY KEY ("userId","siteId")
);

-- CreateIndex
CREATE INDEX "FavoriteSite_siteId_idx" ON "FavoriteSite"("siteId");

-- AddForeignKey
ALTER TABLE "FavoriteSite" ADD CONSTRAINT "FavoriteSite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FavoriteSite" ADD CONSTRAINT "FavoriteSite_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

