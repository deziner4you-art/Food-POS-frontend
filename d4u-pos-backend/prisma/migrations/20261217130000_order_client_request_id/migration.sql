-- Additive: idempotency key for POST /pos-orders (NULLs are distinct, so existing rows are unaffected).
ALTER TABLE "Order" ADD COLUMN "client_request_id" TEXT;
CREATE UNIQUE INDEX "Order_store_id_client_request_id_key" ON "Order"("store_id", "client_request_id");
