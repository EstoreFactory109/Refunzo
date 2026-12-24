-- Fee overcharge claim net of Amazon's own corrections (reimbursement logic 2026, QUIRKS #60).
-- When Amazon re-measures a product it refunds part of the fulfillment fee on recent orders by itself (Finances API service fee
-- events with FeeReason WeightDimensionChange). CreditedAmount is what it refunded that way on the claim window's orders; the
-- claim's ExpectedAmount is the overcharge minus this. NULL on rows the importer has not priced since.
ALTER TABLE BackendFees
  ADD CreditedAmount DOUBLE NULL;
