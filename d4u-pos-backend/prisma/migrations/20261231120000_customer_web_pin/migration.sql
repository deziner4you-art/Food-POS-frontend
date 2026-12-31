-- Website customer login PIN. Additive: no existing data changes.
CREATE TABLE "CustomerWebPin" (
    "customer_id" INTEGER NOT NULL,
    "pinHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "setBy" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerWebPin_pkey" PRIMARY KEY ("customer_id")
);
ALTER TABLE "CustomerWebPin" ADD CONSTRAINT "CustomerWebPin_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
