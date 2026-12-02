-- AlterEnum: change one 200A module's harmonic settings (harm_setting_200 screen).
-- fields = { enN, ordN, ampN, degN, kcmpN (N 1..13) } or { reset: 1 }.
-- HMI applies, posts /receiver/settings with settings.harmonic, then ACKs
ALTER TYPE "DeviceCommandPower" ADD VALUE 'setHarmonic';
