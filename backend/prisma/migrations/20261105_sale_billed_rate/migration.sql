-- What a counter bill printed for each piece, kept on the sale so the bill can
-- be reproduced exactly: the rate before any discount, and what the discount
-- was called. The saree's own retailPrice moves with repricing, so reading it
-- back later printed a rate the customer never saw — and the customer's copy
-- was drawn from the till's basket instead, which is how bill
-- RETAIL-H-144-001 printed a saree twice and charged for it.
--
-- Purely additive and nullable: every existing sale keeps its amount, and a
-- reprint of one falls back to the saree's price exactly as it did before.

-- AlterTable
ALTER TABLE "SaleRecord" ADD COLUMN "originalPrice" DECIMAL(12,2);
ALTER TABLE "SaleRecord" ADD COLUMN "discountNote" TEXT;
