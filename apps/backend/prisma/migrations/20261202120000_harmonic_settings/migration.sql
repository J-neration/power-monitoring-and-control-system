-- AlterEnum: read the 200A module harmonic settings (module 0). HMI posts /receiver/settings with settings.harmonic
ALTER TYPE "DeviceCommandPower" ADD VALUE 'refreshHarmonicSettings';

-- AlterTable: 200A module harmonic settings (harm_setting_200 screen), only sent on request
ALTER TABLE "InstallationDeviceSettings" ADD COLUMN     "harmonic" JSONB,
ADD COLUMN     "harmonicUpdatedAt" TIMESTAMP(3);
