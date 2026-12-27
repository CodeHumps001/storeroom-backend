-- Store manufacturer barcodes as text strings to preserve leading zeros.
UPDATE "Product"
SET "barcode" = btrim(regexp_replace("barcode", '[[:space:]]+', '', 'g'))
WHERE "barcode" IS NOT NULL;

ALTER TABLE "Product"
ALTER COLUMN "barcode" TYPE VARCHAR(200)
USING btrim(regexp_replace("barcode", '[[:space:]]+', '', 'g'))::VARCHAR(200);
