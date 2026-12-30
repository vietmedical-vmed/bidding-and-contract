-- ============================================================
-- Index the invoice date
--
-- "Bán ngoài HĐ" reads the date of the newest invoice line. Without an index the
-- database reads and sorts the whole table (38,098 lines) each time. app_sale has the
-- same table with this index and answers from 4 pages.
-- No data changes. Building it blocks writes to this table for well under a second.
-- Safe to run more than once.
-- Roll back with: DROP INDEX IF EXISTS app_contract.idx_hdbvt_ct_ngay_tai_lieu;
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_hdbvt_ct_ngay_tai_lieu
  ON app_contract.hoa_don_bovattu (ngay_tai_lieu);
