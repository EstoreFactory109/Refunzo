-- Fee overcharge rebuild (reimbursement logic 2026, phase 4).
-- The fees report's fulfillment-only fee (US: expected-fulfillment-fee-per-unit; elsewhere estimated-fee-total minus
-- estimated-referral-fee-per-unit), the sale price that picks the rate card's price column, and Amazon's product group
-- (Australian columns depend on it). Kept on the Amazon row; EstimatedFeesTotal stays in Fees as before.
ALTER TABLE FeeProtector
  ADD FulfillmentFee DOUBLE NULL,
  ADD SalesPrice DOUBLE NULL,
  ADD ProductGroup VARCHAR(256) NULL;
