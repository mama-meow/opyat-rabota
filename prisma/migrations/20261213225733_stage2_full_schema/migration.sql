/*
  Warnings:

  - You are about to drop the column `price` on the `Tariff` table. All the data in the column will be lost.
  - Added the required column `amount` to the `Tariff` table without a default value. This is not possible if the table is not empty.
  - Added the required column `validFrom` to the `Tariff` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE');

-- CreateEnum
CREATE TYPE "StudentStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "BuildingStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "RoomCondition" AS ENUM ('AVAILABLE', 'MAINTENANCE', 'CLOSED');

-- CreateEnum
CREATE TYPE "AccommodationStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BackupType" AS ENUM ('MANUAL', 'AUTO');

-- CreateEnum
CREATE TYPE "BackupStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "finance"."TariffPeriodType" AS ENUM ('MONTHLY');

-- CreateEnum
CREATE TYPE "finance"."TariffStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "finance"."ChargeType" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "finance"."ChargeStatus" AS ENUM ('ACTIVE');

-- CreateEnum
CREATE TYPE "finance"."PaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "finance"."PaymentStatus" AS ENUM ('POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "finance"."PaymentAllocationStatus" AS ENUM ('ACTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "finance"."AdjustmentType" AS ENUM ('CHARGE_CORRECTION', 'PAYMENT_CANCELLATION', 'REFUND', 'WRITE_OFF', 'PAYMENT_REALLOCATION');

-- CreateEnum
CREATE TYPE "finance"."FinancePeriodStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "finance"."Tariff" DROP COLUMN "price",
ADD COLUMN     "amount" DECIMAL(12,2) NOT NULL,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "isDefault" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "periodType" "finance"."TariffPeriodType" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN     "status" "finance"."TariffStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "studentId" UUID,
ADD COLUMN     "validFrom" DATE NOT NULL,
ADD COLUMN     "validTo" DATE,
ALTER COLUMN "id" SET DEFAULT gen_random_uuid();

-- AlterTable
ALTER TABLE "Setting" ADD COLUMN     "description" TEXT,
ADD COLUMN     "updatedBy" UUID,
ALTER COLUMN "id" SET DEFAULT gen_random_uuid();

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT,
    "roleId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "lastLoginAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Student" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "lastName" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "middleName" TEXT,
    "birthDate" DATE,
    "gender" "Gender",
    "phone" TEXT,
    "registrationAddress" TEXT,
    "educationalInstitution" TEXT,
    "faculty" TEXT,
    "specialty" TEXT,
    "studentGroup" TEXT,
    "documentType" TEXT,
    "documentNumber" TEXT,
    "status" "StudentStatus" NOT NULL DEFAULT 'ACTIVE',
    "note" TEXT,
    "tariffId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Student_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudentDocument" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "studentId" UUID NOT NULL,
    "filePath" TEXT NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudentDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dormitory" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "address" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Dormitory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Building" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "dormitoryId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "status" "BuildingStatus" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Building_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Floor" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "buildingId" UUID NOT NULL,
    "floorNumber" INTEGER NOT NULL,
    "name" TEXT,
    "description" TEXT,

    CONSTRAINT "Floor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Room" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "floorId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "roomType" TEXT,
    "condition" "RoomCondition" NOT NULL DEFAULT 'AVAILABLE',
    "description" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Room_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoomPhoto" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "roomId" UUID NOT NULL,
    "filePath" TEXT NOT NULL,
    "originalFileName" TEXT,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "isMain" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoomPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Accommodation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "studentId" UUID NOT NULL,
    "roomId" UUID NOT NULL,
    "checkInDate" DATE NOT NULL,
    "checkOutDate" DATE,
    "status" "AccommodationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Accommodation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Backup" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" "BackupType" NOT NULL DEFAULT 'MANUAL',
    "status" "BackupStatus" NOT NULL DEFAULT 'RUNNING',
    "filePath" TEXT,
    "fileSizeBytes" BIGINT,
    "errorMessage" TEXT,
    "createdBy" UUID,
    "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "Backup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" UUID,
    "timestamp" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "previousValues" JSONB,
    "newValues" JSONB,
    "description" TEXT,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance"."FinancePeriod" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "status" "finance"."FinancePeriodStatus" NOT NULL DEFAULT 'OPEN',
    "closedBy" UUID,
    "closedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancePeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance"."Charge" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "accommodationId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "financePeriodId" UUID NOT NULL,
    "type" "finance"."ChargeType" NOT NULL,
    "status" "finance"."ChargeStatus" NOT NULL DEFAULT 'ACTIVE',
    "amount" DECIMAL(12,2) NOT NULL,
    "tariffId" UUID,
    "tariffNameSnapshot" VARCHAR(200) NOT NULL,
    "tariffAmountSnapshot" DECIMAL(12,2) NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "reason" TEXT,
    "createdBy" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Charge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance"."Payment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "studentId" UUID NOT NULL,
    "financePeriodId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "paymentDate" DATE NOT NULL,
    "method" "finance"."PaymentMethod" NOT NULL,
    "relatedPeriodStart" DATE,
    "description" TEXT,
    "status" "finance"."PaymentStatus" NOT NULL DEFAULT 'POSTED',
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance"."PaymentAllocation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "paymentId" UUID NOT NULL,
    "chargeId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "finance"."PaymentAllocationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance"."FinancialAdjustment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" "finance"."AdjustmentType" NOT NULL,
    "studentId" UUID NOT NULL,
    "financePeriodId" UUID NOT NULL,
    "chargeId" UUID,
    "paymentId" UUID,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "adjustmentDate" DATE NOT NULL,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "FinancialAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key" ON "Role"("code");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE INDEX "User_roleId_idx" ON "User"("roleId");

-- CreateIndex
CREATE INDEX "Student_lastName_firstName_idx" ON "Student"("lastName", "firstName");

-- CreateIndex
CREATE INDEX "Student_studentGroup_idx" ON "Student"("studentGroup");

-- CreateIndex
CREATE INDEX "Student_phone_idx" ON "Student"("phone");

-- CreateIndex
CREATE INDEX "Student_documentNumber_idx" ON "Student"("documentNumber");

-- CreateIndex
CREATE INDEX "Student_status_idx" ON "Student"("status");

-- CreateIndex
CREATE INDEX "StudentDocument_studentId_idx" ON "StudentDocument"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "Dormitory_name_key" ON "Dormitory"("name");

-- CreateIndex
CREATE INDEX "Building_dormitoryId_idx" ON "Building"("dormitoryId");

-- CreateIndex
CREATE UNIQUE INDEX "Building_dormitoryId_name_key" ON "Building"("dormitoryId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Floor_buildingId_floorNumber_key" ON "Floor"("buildingId", "floorNumber");

-- CreateIndex
CREATE INDEX "Room_condition_idx" ON "Room"("condition");

-- CreateIndex
CREATE UNIQUE INDEX "Room_floorId_number_key" ON "Room"("floorId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "RoomPhoto_filePath_key" ON "RoomPhoto"("filePath");

-- CreateIndex
CREATE INDEX "RoomPhoto_roomId_idx" ON "RoomPhoto"("roomId");

-- CreateIndex
CREATE INDEX "Accommodation_roomId_status_idx" ON "Accommodation"("roomId", "status");

-- CreateIndex
CREATE INDEX "Accommodation_studentId_idx" ON "Accommodation"("studentId");

-- CreateIndex
CREATE INDEX "Accommodation_checkInDate_idx" ON "Accommodation"("checkInDate");

-- CreateIndex
CREATE INDEX "Backup_startedAt_idx" ON "Backup"("startedAt");

-- CreateIndex
CREATE INDEX "Backup_status_idx" ON "Backup"("status");

-- CreateIndex
CREATE INDEX "AuditLog_timestamp_idx" ON "AuditLog"("timestamp");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

-- CreateIndex
CREATE INDEX "FinancePeriod_status_idx" ON "finance"."FinancePeriod"("status");

-- CreateIndex
CREATE UNIQUE INDEX "FinancePeriod_year_month_key" ON "finance"."FinancePeriod"("year", "month");

-- CreateIndex
CREATE INDEX "Charge_accommodationId_financePeriodId_idx" ON "finance"."Charge"("accommodationId", "financePeriodId");

-- CreateIndex
CREATE INDEX "Charge_studentId_financePeriodId_idx" ON "finance"."Charge"("studentId", "financePeriodId");

-- CreateIndex
CREATE INDEX "Charge_periodStart_periodEnd_idx" ON "finance"."Charge"("periodStart", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "Charge_id_studentId_key" ON "finance"."Charge"("id", "studentId");

-- CreateIndex
CREATE INDEX "Payment_studentId_paymentDate_idx" ON "finance"."Payment"("studentId", "paymentDate");

-- CreateIndex
CREATE INDEX "Payment_paymentDate_idx" ON "finance"."Payment"("paymentDate");

-- CreateIndex
CREATE INDEX "Payment_studentId_financePeriodId_idx" ON "finance"."Payment"("studentId", "financePeriodId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_id_studentId_key" ON "finance"."Payment"("id", "studentId");

-- CreateIndex
CREATE INDEX "PaymentAllocation_chargeId_idx" ON "finance"."PaymentAllocation"("chargeId");

-- CreateIndex
CREATE INDEX "PaymentAllocation_studentId_chargeId_idx" ON "finance"."PaymentAllocation"("studentId", "chargeId");

-- CreateIndex
CREATE INDEX "FinancialAdjustment_studentId_financePeriodId_idx" ON "finance"."FinancialAdjustment"("studentId", "financePeriodId");

-- CreateIndex
CREATE INDEX "FinancialAdjustment_chargeId_studentId_idx" ON "finance"."FinancialAdjustment"("chargeId", "studentId");

-- CreateIndex
CREATE INDEX "FinancialAdjustment_paymentId_studentId_idx" ON "finance"."FinancialAdjustment"("paymentId", "studentId");

-- CreateIndex
CREATE INDEX "FinancialAdjustment_type_idx" ON "finance"."FinancialAdjustment"("type");

-- CreateIndex
CREATE INDEX "Tariff_status_validFrom_idx" ON "finance"."Tariff"("status", "validFrom");

-- CreateIndex
CREATE INDEX "Tariff_validFrom_validTo_idx" ON "finance"."Tariff"("validFrom", "validTo");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Student" ADD CONSTRAINT "Student_tariffId_fkey" FOREIGN KEY ("tariffId") REFERENCES "finance"."Tariff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentDocument" ADD CONSTRAINT "StudentDocument_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Building" ADD CONSTRAINT "Building_dormitoryId_fkey" FOREIGN KEY ("dormitoryId") REFERENCES "Dormitory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Floor" ADD CONSTRAINT "Floor_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Room" ADD CONSTRAINT "Room_floorId_fkey" FOREIGN KEY ("floorId") REFERENCES "Floor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomPhoto" ADD CONSTRAINT "RoomPhoto_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Accommodation" ADD CONSTRAINT "Accommodation_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Accommodation" ADD CONSTRAINT "Accommodation_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Accommodation" ADD CONSTRAINT "Accommodation_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Backup" ADD CONSTRAINT "Backup_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Setting" ADD CONSTRAINT "Setting_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Tariff" ADD CONSTRAINT "Tariff_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."FinancePeriod" ADD CONSTRAINT "FinancePeriod_closedBy_fkey" FOREIGN KEY ("closedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Charge" ADD CONSTRAINT "Charge_accommodationId_fkey" FOREIGN KEY ("accommodationId") REFERENCES "Accommodation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Charge" ADD CONSTRAINT "Charge_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Charge" ADD CONSTRAINT "Charge_financePeriodId_fkey" FOREIGN KEY ("financePeriodId") REFERENCES "finance"."FinancePeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Charge" ADD CONSTRAINT "Charge_tariffId_fkey" FOREIGN KEY ("tariffId") REFERENCES "finance"."Tariff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Charge" ADD CONSTRAINT "Charge_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Payment" ADD CONSTRAINT "Payment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Payment" ADD CONSTRAINT "Payment_financePeriodId_fkey" FOREIGN KEY ("financePeriodId") REFERENCES "finance"."FinancePeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."Payment" ADD CONSTRAINT "Payment_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_paymentId_studentId_fkey" FOREIGN KEY ("paymentId", "studentId") REFERENCES "finance"."Payment"("id", "studentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."PaymentAllocation" ADD CONSTRAINT "PaymentAllocation_chargeId_studentId_fkey" FOREIGN KEY ("chargeId", "studentId") REFERENCES "finance"."Charge"("id", "studentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "FinancialAdjustment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "FinancialAdjustment_financePeriodId_fkey" FOREIGN KEY ("financePeriodId") REFERENCES "finance"."FinancePeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "FinancialAdjustment_chargeId_studentId_fkey" FOREIGN KEY ("chargeId", "studentId") REFERENCES "finance"."Charge"("id", "studentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "FinancialAdjustment_paymentId_studentId_fkey" FOREIGN KEY ("paymentId", "studentId") REFERENCES "finance"."Payment"("id", "studentId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance"."FinancialAdjustment" ADD CONSTRAINT "FinancialAdjustment_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
