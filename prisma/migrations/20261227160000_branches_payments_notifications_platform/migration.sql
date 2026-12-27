ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'BRANCH_MANAGER';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUPER_ADMIN';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'MOBILE_MONEY';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'CREDIT';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'SPLIT';

CREATE TYPE "PaymentStatus" AS ENUM ('PAID', 'PARTIAL', 'CREDIT_PENDING');
CREATE TYPE "NotificationType" AS ENUM (
  'LOW_STOCK',
  'OUT_OF_STOCK',
  'SALE',
  'CREDIT_DUE',
  'SUBSCRIPTION',
  'SYSTEM'
);

DROP INDEX IF EXISTS "Product_barcode_key";
CREATE UNIQUE INDEX "Product_organizationId_barcode_key"
  ON "Product"("organizationId", "barcode");

ALTER TABLE "Organization"
  ADD COLUMN "currentPeriodEnd" TIMESTAMP(3),
  ADD COLUMN "isSuspended" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "Branch" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "location" TEXT NOT NULL,
  "phone" TEXT,
  "isMainBranch" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Branch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Branch_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Branch_organizationId_name_key" ON "Branch"("organizationId", "name");
CREATE INDEX "Branch_organizationId_isActive_idx" ON "Branch"("organizationId", "isActive");

INSERT INTO "Branch" ("id", "organizationId", "name", "location", "isMainBranch", "isActive")
SELECT gen_random_uuid()::text, o."id", 'Main Branch', o."location", true, true
FROM "Organization" o
WHERE NOT EXISTS (
  SELECT 1 FROM "Branch" b WHERE b."organizationId" = o."id" AND b."isMainBranch" = true
);

CREATE TABLE "BranchStock" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "productId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 0,
  "lowStockThreshold" INTEGER NOT NULL DEFAULT 10,
  CONSTRAINT "BranchStock_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BranchStock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BranchStock_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "BranchStock_productId_branchId_key" ON "BranchStock"("productId", "branchId");
CREATE INDEX "BranchStock_branchId_quantity_idx" ON "BranchStock"("branchId", "quantity");

INSERT INTO "BranchStock" ("id", "productId", "branchId", "quantity")
SELECT gen_random_uuid()::text, p."id", b."id", p."quantity"
FROM "Product" p
JOIN "Branch" b ON b."organizationId" = p."organizationId" AND b."isMainBranch" = true;

CREATE TABLE "StockTransfer" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "productId" TEXT NOT NULL,
  "fromBranchId" TEXT NOT NULL,
  "toBranchId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockTransfer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StockTransfer_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StockTransfer_fromBranchId_fkey" FOREIGN KEY ("fromBranchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StockTransfer_toBranchId_fkey" FOREIGN KEY ("toBranchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "StockTransfer_fromBranchId_createdAt_idx" ON "StockTransfer"("fromBranchId", "createdAt");
CREATE INDEX "StockTransfer_toBranchId_createdAt_idx" ON "StockTransfer"("toBranchId", "createdAt");

ALTER TABLE "User"
  ADD COLUMN "branchId" TEXT,
  ADD COLUMN "allBranchesAccess" BOOLEAN NOT NULL DEFAULT false;
UPDATE "User" SET "allBranchesAccess" = true WHERE "role" = 'OWNER';
UPDATE "User" u
SET "branchId" = b."id"
FROM "Branch" b
WHERE b."organizationId" = u."organizationId"
  AND b."isMainBranch" = true
  AND u."role" <> 'OWNER'
  AND u."branchId" IS NULL;
ALTER TABLE "User" ADD CONSTRAINT "User_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Sale"
  ADD COLUMN "branchId" TEXT,
  ADD COLUMN "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'PAID',
  ADD COLUMN "paymentReference" TEXT,
  ADD COLUMN "changeGiven" DOUBLE PRECISION;
UPDATE "Sale"
SET "branchId" = b."id",
    "changeGiven" = COALESCE("Sale"."change", 0)
FROM "Branch" b
WHERE b."organizationId" = "Sale"."organizationId" AND b."isMainBranch" = true;
ALTER TABLE "Sale" ALTER COLUMN "branchId" SET NOT NULL;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Sale_branchId_createdAt_idx" ON "Sale"("branchId", "createdAt");

ALTER TABLE "Credit" ADD COLUMN "branchId" TEXT, ADD COLUMN "saleId" TEXT;
UPDATE "Credit" c
SET "branchId" = b."id"
FROM "Branch" b
WHERE b."organizationId" = c."organizationId"
  AND b."isMainBranch" = true;
ALTER TABLE "Credit" ADD CONSTRAINT "Credit_branchId_fkey"
  FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Credit" ADD CONSTRAINT "Credit_saleId_fkey"
  FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Credit_saleId_key" ON "Credit"("saleId");

CREATE TABLE "SalePayment" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "saleId" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "reference" TEXT,
  CONSTRAINT "SalePayment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SalePayment_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "Notification" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "organizationId" TEXT NOT NULL,
  "branchId" TEXT,
  "userId" TEXT,
  "type" "NotificationType" NOT NULL,
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "isRead" BOOLEAN NOT NULL DEFAULT false,
  "link" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Notification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Notification_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "Notification_organizationId_isRead_createdAt_idx" ON "Notification"("organizationId", "isRead", "createdAt");
CREATE INDEX "Notification_branchId_createdAt_idx" ON "Notification"("branchId", "createdAt");

CREATE TABLE "PlatformConfig" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "proMonthlyPrice" DOUBLE PRECISION NOT NULL DEFAULT 100,
  "freeProductLimit" INTEGER NOT NULL DEFAULT 50,
  "freeBranchLimit" INTEGER NOT NULL DEFAULT 1,
  "freeStaffLimit" INTEGER NOT NULL DEFAULT 1,
  "proBranchLimit" INTEGER,
  "proStaffLimit" INTEGER NOT NULL DEFAULT 5,
  "trialLengthDays" INTEGER NOT NULL DEFAULT 14,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformConfig_pkey" PRIMARY KEY ("id")
);
INSERT INTO "PlatformConfig" ("id") VALUES ('global');

CREATE TABLE "PaymentWebhookEvent" (
  "id" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);
