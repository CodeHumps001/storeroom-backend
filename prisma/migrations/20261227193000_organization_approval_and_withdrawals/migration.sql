ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'RESTAURANT';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'CAFE';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'BAKERY';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'MANUFACTURING';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'SERVICE';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'HOSPITAL';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'CLINIC';
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'AGRICULTURE';

CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "WithdrawalStatus" AS ENUM ('PENDING', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED');
CREATE TYPE "PayoutMethod" AS ENUM ('BANK', 'MOBILE_MONEY');

ALTER TABLE "Organization"
ADD COLUMN "approvalStatus" "ApprovalStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN "approvalReviewedById" TEXT,
ADD COLUMN "approvalSmsSentAt" TIMESTAMP(3),
ADD COLUMN "approvalSmsError" TEXT;

CREATE TABLE "WithdrawalRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "amountPesewas" INTEGER NOT NULL,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "payoutMethod" "PayoutMethod" NOT NULL,
    "recipientName" TEXT NOT NULL,
    "accountNumber" TEXT NOT NULL,
    "bankName" TEXT,
    "mobileNetwork" TEXT,
    "transferReference" TEXT,
    "adminNote" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "WithdrawalRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WithdrawalRequest_organizationId_status_requestedAt_idx"
ON "WithdrawalRequest"("organizationId", "status", "requestedAt");

CREATE INDEX "WithdrawalRequest_status_requestedAt_idx"
ON "WithdrawalRequest"("status", "requestedAt");

ALTER TABLE "WithdrawalRequest"
ADD CONSTRAINT "WithdrawalRequest_organizationId_fkey"
FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
