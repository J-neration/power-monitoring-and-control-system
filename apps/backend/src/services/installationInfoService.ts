import { prisma } from "../lib/prisma.js";
import { installationInfo, type InstallationInfo } from "../lib/installationInfo.js";

/** 설치지점의 HMI 표시 정보. 설치지점이 없으면 null */
export const getInstallationInfo = async (
  installationId: string,
): Promise<InstallationInfo | null> => {
  const row = await prisma.installation.findUnique({
    where: { id: installationId },
    select: { label: true, moduleName: true, site: { select: { name: true } } },
  });
  if (!row) return null;
  return installationInfo({
    siteName: row.site.name,
    label: row.label,
    moduleName: row.moduleName,
  });
};
