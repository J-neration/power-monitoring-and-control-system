-- AlterEnum: HMI screen password change command (module 0, fields = { password: 4 digits }).
-- The password is wiped from the command once the HMI takes it, or when it expires / is cancelled.
ALTER TYPE "DeviceCommandPower" ADD VALUE 'setPassword';
