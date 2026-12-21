-- Migration 022: sales outside the contracts, and the adjustments that place them.
-- An invoice line counts for a contract item when its so_hd is the contract's so_hd and its
-- ma_chung is one of the contract's items (migrations 020-021). About a third of the lines
-- (December 2026) match no item: the contract was entered with items missing, the invoice names
-- an appendix (PL04/...) or no contract at all, or the line has no ma_chung. The "Bán ngoài HĐ"
-- tab lists them and an admin records one decision per group in invoice_adjustments:
--
--   scope          key1          key2        group
--   so_hd          invoice so_hd ''          so_hd that is no contract's
--   customer       ma_kh         ''          lines without so_hd, every invoice of the customer
--   invoice        so_tai_lieu   ''          lines without so_hd, one invoice
--   contract_code  ma_hd         ma_chung    contract + code that is not one of its items
--   contract_text  ma_hd         san_pham    contract + line without ma_chung
--
--   action            effect
--   to_contract       the lines count for target_ma_hd (scopes so_hd, customer, invoice,
--                     contract_code)
--   to_item           the lines count as target_ma_chung / target_ma_ncc of the same contract
--   add_item          adds the item (key2, target_ma_ncc, ten_hang_hoa, so_luong, don_gia) to
--                     contract key1; kept here, not in contract_items, which seed.py reloads
--   ignore            confirmed as sold outside the contracts: counts nowhere, leaves the list
--   pending_contract  the contract is not entered yet: counts nowhere, leaves the list
--
-- Undo sets deleted_at. Rules match on keys, so they also take later invoices of the group.
-- A rule only places lines that match no item by themselves: once the contract or the item is
-- entered, the line counts directly and the rule no longer touches it.
--
-- The direct match stays as it was (index on so_hd + ma_chung); the lines placed by rules are
-- found from the rules (invoice_lines_adjusted) and added to it. contract_items_all (contract_items
-- plus added items) replaces contract_items where items are matched. With no rule, every number
-- is the same as before: checked against a snapshot when applied.

-- ============================================================
-- 1. Adjustments
-- ============================================================
CREATE TABLE IF NOT EXISTS app_contract.invoice_adjustments (
    id              bigserial PRIMARY KEY,
    scope           text NOT NULL CHECK (scope IN ('so_hd', 'customer', 'invoice', 'contract_code', 'contract_text')),
    key1            text NOT NULL,
    key2            text NOT NULL DEFAULT '',
    action          text NOT NULL CHECK (action IN ('to_contract', 'to_item', 'add_item', 'ignore', 'pending_contract')),
    target_ma_hd    text,
    target_ma_chung text,
    target_ma_ncc   text,
    ten_hang_hoa    text,
    so_luong        numeric,
    don_gia         numeric,
    note            text,
    created_by      text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_by      text,
    deleted_at      timestamptz,
    CHECK (action <> 'to_contract' OR target_ma_hd IS NOT NULL),
    CHECK (action <> 'to_item' OR target_ma_chung IS NOT NULL),
    CHECK (action <> 'add_item' OR (scope = 'contract_code' AND so_luong IS NOT NULL))
);

-- One live decision per group.
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoice_adjustments_live
    ON app_contract.invoice_adjustments (scope, key1, key2) WHERE deleted_at IS NULL;

ALTER TABLE app_contract.invoice_adjustments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_contract.invoice_adjustments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON app_contract.invoice_adjustments TO service_role;
GRANT USAGE ON SEQUENCE app_contract.invoice_adjustments_id_seq TO service_role;

-- Rules of scope invoice look lines up by invoice number.
CREATE INDEX IF NOT EXISTS idx_hdbvt_ct_so_tai_lieu ON app_contract.hoa_don_bovattu (so_tai_lieu);

-- ============================================================
-- 2. Contract items plus the items added by adjustments
-- ============================================================
-- Added items get ids above 1e9, so they come after the contract's own lines.
CREATE OR REPLACE VIEW app_contract.contract_items_all AS
SELECT ci.id, ci.ma_hd, ci.ma_chung, ci.ma_ncc, ci.ten_hang_hoa, ci.so_luong, ci.don_gia,
       false AS bo_sung
FROM app_contract.contract_items ci
UNION ALL
SELECT (1000000000 + a.id)::int, a.key1, a.key2, a.target_ma_ncc, a.ten_hang_hoa, a.so_luong,
       a.don_gia, true
FROM app_contract.invoice_adjustments a
JOIN app_contract.contract_contracts cc ON cc.ma_hd = a.key1
WHERE a.action = 'add_item' AND a.deleted_at IS NULL;

-- ============================================================
-- 3. Lines placed by a rule
-- ============================================================
-- Starts from the rules, so it stays small and quick. ma_hd_eff / ma_chung_eff: where the line
-- ends up; counted only if that code is an item of that contract (contract_sold_lines).
CREATE OR REPLACE VIEW app_contract.invoice_lines_adjusted AS
WITH a AS (
    SELECT * FROM app_contract.invoice_adjustments WHERE deleted_at IS NULL
),
-- Lines with no contract of their own, given one by a rule: an invoice rule before a customer rule.
by_contract AS (
    SELECT inv.id, r.target_ma_hd AS ma_hd1
    FROM a r
    JOIN app_contract.hoa_don_bovattu inv ON inv.so_hd = r.key1
    WHERE r.scope = 'so_hd' AND r.action = 'to_contract'
      AND NOT EXISTS (SELECT 1 FROM app_contract.contract_contracts c WHERE c.so_hd = inv.so_hd)
    UNION ALL
    SELECT inv.id, r.target_ma_hd
    FROM a r
    JOIN app_contract.hoa_don_bovattu inv ON inv.so_tai_lieu = r.key1
    WHERE r.scope = 'invoice' AND r.action = 'to_contract' AND btrim(COALESCE(inv.so_hd, '')) = ''
    UNION ALL
    SELECT inv.id, r.target_ma_hd
    FROM a r
    JOIN app_contract.hoa_don_bovattu inv ON inv.ma_kh = r.key1
    WHERE r.scope = 'customer' AND r.action = 'to_contract' AND btrim(COALESCE(inv.so_hd, '')) = ''
      AND NOT EXISTS (SELECT 1 FROM a ri WHERE ri.scope = 'invoice' AND ri.key1 = inv.so_tai_lieu)
),
-- Lines of their own contract whose code (or text, without a code) has a rule there.
by_code AS (
    SELECT inv.id, cc.ma_hd AS ma_hd1
    FROM a r
    JOIN app_contract.contract_contracts cc ON cc.ma_hd = r.key1
    JOIN app_contract.hoa_don_bovattu inv ON inv.so_hd = cc.so_hd AND inv.ma_chung = r.key2
    WHERE r.scope = 'contract_code' AND r.action IN ('to_contract', 'to_item')
    UNION ALL
    SELECT inv.id, cc.ma_hd
    FROM a r
    JOIN app_contract.contract_contracts cc ON cc.ma_hd = r.key1
    JOIN app_contract.hoa_don_bovattu inv ON inv.so_hd = cc.so_hd AND inv.ma_chung IS NULL
                                         AND inv.san_pham = r.key2
    WHERE r.scope = 'contract_text' AND r.action = 'to_item'
),
base AS (
    SELECT b.id, b.ma_hd1 FROM by_contract b
    UNION ALL
    SELECT b.id, b.ma_hd1 FROM by_code b
),
moved AS (
    -- A code that is not an item of its contract, moved to another contract.
    SELECT b.id, inv.ma_chung, inv.san_pham, inv.ma_vat_tu, inv.ngay_tai_lieu, inv.so_luong,
           CASE
               WHEN mv.action = 'to_contract'
                    AND NOT EXISTS (SELECT 1 FROM app_contract.contract_items_all it
                                    WHERE it.ma_hd = b.ma_hd1 AND it.ma_chung = inv.ma_chung)
               THEN mv.target_ma_hd ELSE b.ma_hd1
           END AS ma_hd2
    FROM base b
    JOIN app_contract.hoa_don_bovattu inv ON inv.id = b.id
    LEFT JOIN a mv ON mv.scope = 'contract_code' AND mv.key1 = b.ma_hd1 AND mv.key2 = inv.ma_chung
)
SELECT
    m.id,
    m.ma_hd2 AS ma_hd_eff,
    CASE WHEN rm.id IS NOT NULL THEN rm.target_ma_chung ELSE m.ma_chung END AS ma_chung_eff,
    rm.target_ma_ncc AS ma_ncc_forced,
    m.ma_vat_tu,
    m.ngay_tai_lieu,
    m.so_luong
FROM moved m
-- A code (or a line without one) that is not an item of the contract, counted as one of its items.
LEFT JOIN LATERAL (
    SELECT r.id, r.target_ma_chung, r.target_ma_ncc
    FROM a r
    WHERE r.action = 'to_item' AND r.key1 = m.ma_hd2
      AND ((r.scope = 'contract_code' AND r.key2 = m.ma_chung
            AND NOT EXISTS (SELECT 1 FROM app_contract.contract_items_all it
                            WHERE it.ma_hd = m.ma_hd2 AND it.ma_chung = m.ma_chung))
        OR (r.scope = 'contract_text' AND m.ma_chung IS NULL AND r.key2 = m.san_pham))
    LIMIT 1
) rm ON true
WHERE m.ma_hd2 IS NOT NULL;

-- ============================================================
-- 4. Lines counted for a contract item (read by the fiscal-year functions)
-- ============================================================
-- The direct match exactly as in migration 020 (on contract_items_all), plus the lines placed by
-- a rule, which match no item by themselves. Same columns, so CREATE OR REPLACE keeps the grants.
CREATE OR REPLACE VIEW app_contract.contract_sold_lines AS
WITH variants AS (
    SELECT it.ma_hd, it.ma_chung,
           COUNT(DISTINCT COALESCE(it.ma_ncc, '')) AS n_ncc,
           MIN(it.ma_ncc) AS only_ncc
    FROM app_contract.contract_items_all it
    WHERE it.ma_chung IS NOT NULL
    GROUP BY it.ma_hd, it.ma_chung
)
SELECT
    cc.ma_hd,
    inv.so_hd,
    inv.ma_chung,
    CASE
        WHEN v.n_ncc = 1 THEN v.only_ncc
        -- The article's ma_ncc, only when dm_vat_tu gives it one: placeholders such as
        -- 'Chưa có' have many and match no item. Looked up only for multi-variant groups.
        ELSE (SELECT CASE WHEN COUNT(DISTINCT dm.ma_ncc) = 1 THEN MIN(dm.ma_ncc) END
              FROM shared.dm_vat_tu dm
              WHERE dm.ma_bravo = inv.ma_vat_tu AND dm.ma_ncc IS NOT NULL)
    END AS ma_ncc,
    inv.ngay_tai_lieu,
    COALESCE(inv.so_luong, 0)::numeric AS so_luong
FROM app_contract.hoa_don_bovattu inv
JOIN app_contract.contract_contracts cc ON cc.so_hd = inv.so_hd
JOIN variants v ON v.ma_hd = cc.ma_hd AND v.ma_chung = inv.ma_chung
UNION ALL
SELECT
    cc.ma_hd,
    cc.so_hd,
    adj.ma_chung_eff,
    CASE
        WHEN adj.ma_ncc_forced IS NOT NULL THEN adj.ma_ncc_forced
        WHEN v.n_ncc = 1 THEN v.only_ncc
        ELSE (SELECT CASE WHEN COUNT(DISTINCT dm.ma_ncc) = 1 THEN MIN(dm.ma_ncc) END
              FROM shared.dm_vat_tu dm
              WHERE dm.ma_bravo = adj.ma_vat_tu AND dm.ma_ncc IS NOT NULL)
    END,
    adj.ngay_tai_lieu,
    COALESCE(adj.so_luong, 0)::numeric
FROM app_contract.invoice_lines_adjusted adj
JOIN app_contract.contract_contracts cc ON cc.ma_hd = adj.ma_hd_eff
JOIN variants v ON v.ma_hd = adj.ma_hd_eff AND v.ma_chung = adj.ma_chung_eff;

-- ============================================================
-- 5. Items view: direct sales as in migration 021, plus the lines placed by a rule
-- ============================================================
-- Same columns, names and types as migration 021, so CREATE OR REPLACE keeps the grants.
CREATE OR REPLACE VIEW app_contract.contract_items_remaining_view AS
WITH items_grouped AS (
    SELECT
        MIN(ci.id) AS id,
        ci.ma_hd,
        ci.ma_chung,
        ci.ma_ncc,
        ci.ten_hang_hoa,
        SUM(ci.so_luong) AS so_luong_hd,
        ci.don_gia
    FROM app_contract.contract_items_all ci
    GROUP BY ci.ma_hd, ci.ma_chung, ci.ma_ncc, ci.ten_hang_hoa, ci.don_gia
),
items_alloc AS (
    -- Order of the lines of one code: what earlier lines take before this one, and the last line.
    SELECT ig.*,
           COALESCE(SUM(GREATEST(ig.so_luong_hd, 0)) OVER (
               PARTITION BY ig.ma_hd, ig.ma_chung, ig.ma_ncc ORDER BY ig.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS hd_truoc,
           ig.id = MAX(ig.id) OVER (PARTITION BY ig.ma_hd, ig.ma_chung, ig.ma_ncc) AS la_dong_cuoi
    FROM items_grouped ig
),
-- Sales of the lines placed by a rule, per contract, code and variant.
adj_sold AS (
    SELECT sl.ma_hd, sl.ma_chung, sl.ma_ncc, SUM(sl.so_luong)::numeric AS so_luong_ban
    FROM (
        SELECT adj.ma_hd_eff AS ma_hd, adj.ma_chung_eff AS ma_chung,
               CASE
                   WHEN adj.ma_ncc_forced IS NOT NULL THEN adj.ma_ncc_forced
                   WHEN (SELECT COUNT(DISTINCT COALESCE(o.ma_ncc, '')) FROM app_contract.contract_items_all o
                         WHERE o.ma_hd = adj.ma_hd_eff AND o.ma_chung = adj.ma_chung_eff) = 1
                   THEN (SELECT MIN(o.ma_ncc) FROM app_contract.contract_items_all o
                         WHERE o.ma_hd = adj.ma_hd_eff AND o.ma_chung = adj.ma_chung_eff)
                   ELSE (SELECT CASE WHEN COUNT(DISTINCT dm.ma_ncc) = 1 THEN MIN(dm.ma_ncc) END
                         FROM shared.dm_vat_tu dm
                         WHERE dm.ma_bravo = adj.ma_vat_tu AND dm.ma_ncc IS NOT NULL)
               END AS ma_ncc,
               COALESCE(adj.so_luong, 0) AS so_luong
        FROM app_contract.invoice_lines_adjusted adj
    ) sl
    GROUP BY sl.ma_hd, sl.ma_chung, sl.ma_ncc
)
SELECT
    ig.id,
    ig.ma_hd,
    cc.so_hd,
    cc.ma_kh,
    cc.ten_kh,
    cc.mien,
    cc.khay,
    cc.thoi_han,
    ig.ma_chung,
    ig.ma_ncc,
    ig.ten_hang_hoa,
    ig.so_luong_hd,
    ig.don_gia,
    al.so_luong_ban AS so_luong_da_ban,
    CASE
        WHEN kh.type_lvl2 = 'Tư'
        THEN GREATEST(ig.so_luong_hd - al.so_luong_ban, 0)
        ELSE ig.so_luong_hd - al.so_luong_ban
    END AS so_luong_con_lai,
    cc.is_ngoai_khoa,
    (kh.type_lvl2 = 'Tư') AS is_bv_tu,
    CASE
        WHEN LOWER(kh.type_lvl2) = 'công' THEN 'Công'
        WHEN LOWER(kh.type_lvl2) = 'tư' THEN 'Tư'
        WHEN LOWER(kh.type_lvl1) LIKE '%công%' THEN 'Công'
        WHEN LOWER(kh.type_lvl1) LIKE '%tư%' THEN 'Tư'
    END AS loai_bv
FROM items_alloc ig
JOIN app_contract.contract_contracts cc ON cc.ma_hd = ig.ma_hd
LEFT JOIN shared.dm_khach_hang kh ON kh.customer_id = cc.ma_kh
LEFT JOIN LATERAL (
    SELECT SUM(COALESCE(inv.so_luong, 0))::numeric AS so_luong_ban
    FROM app_contract.hoa_don_bovattu inv
    WHERE inv.so_hd = cc.so_hd
      AND inv.ma_chung = ig.ma_chung
      AND (
        -- the contract has only this variant of the ma_chung: every line counts
        NOT EXISTS (
            SELECT 1 FROM app_contract.contract_items_all o
            WHERE o.ma_hd = ig.ma_hd AND o.ma_chung = ig.ma_chung
              AND COALESCE(o.ma_ncc, '') <> COALESCE(ig.ma_ncc, ''))
        -- several variants: only lines whose article has this item's ma_ncc
        OR ig.ma_ncc = (
            SELECT CASE WHEN COUNT(DISTINCT dm.ma_ncc) = 1 THEN MIN(dm.ma_ncc) END
            FROM shared.dm_vat_tu dm
            WHERE dm.ma_bravo = inv.ma_vat_tu AND dm.ma_ncc IS NOT NULL)
      )
) st ON true
LEFT JOIN adj_sold ad ON ad.ma_hd = ig.ma_hd AND ad.ma_chung = ig.ma_chung
                     AND ad.ma_ncc IS NOT DISTINCT FROM ig.ma_ncc
-- The code's sales fill its lines in order (by id): each line up to its quantity, the last
-- line also takes what is sold beyond the contract.
CROSS JOIN LATERAL (
    SELECT COALESCE(st.so_luong_ban, 0) + COALESCE(ad.so_luong_ban, 0) AS tong
) t
CROSS JOIN LATERAL (
    SELECT CASE
               WHEN ig.la_dong_cuoi THEN GREATEST(t.tong - ig.hd_truoc, 0)
               ELSE LEAST(GREATEST(t.tong - ig.hd_truoc, 0), GREATEST(ig.so_luong_hd, 0))
           END AS so_luong_ban
) al;

-- ============================================================
-- 6. Every invoice line with where it counts (the "Bán ngoài HĐ" tab)
-- ============================================================
-- loai: khop (an item of the contract), ngoai_hd (contract found, code not one of its items),
-- khong_ma_chung (contract found, no code), so_hd_chua_co (so_hd of no contract),
-- khong_so_hd (no so_hd). da_xu_ly: the ignore / pending_contract decision of its group.
-- Reads every line: only the admin tab uses it.
CREATE OR REPLACE VIEW app_contract.invoice_lines_eff AS
WITH a AS (
    SELECT * FROM app_contract.invoice_adjustments WHERE deleted_at IS NULL
),
l AS (
    SELECT inv.*,
           btrim(COALESCE(inv.so_hd, '')) = '' AS khong_so,
           cc.ma_hd AS ma_hd_goc,
           adj.id IS NOT NULL AS dieu_chinh,
           CASE WHEN adj.id IS NOT NULL THEN adj.ma_hd_eff ELSE cc.ma_hd END AS ma_hd_eff,
           CASE WHEN adj.id IS NOT NULL THEN adj.ma_chung_eff ELSE inv.ma_chung END AS ma_chung_eff
    FROM app_contract.hoa_don_bovattu inv
    LEFT JOIN app_contract.contract_contracts cc ON cc.so_hd = inv.so_hd
    LEFT JOIN app_contract.invoice_lines_adjusted adj ON adj.id = inv.id
),
-- A join, not NOT EXISTS: loai is repeated in every filter below, and a subquery there ran per
-- row and per use.
codes AS (
    SELECT DISTINCT it.ma_hd, it.ma_chung FROM app_contract.contract_items_all it WHERE it.ma_chung IS NOT NULL
),
k AS (
    SELECT l.*,
           CASE
               WHEN l.ma_hd_eff IS NULL AND l.khong_so THEN 'khong_so_hd'
               WHEN l.ma_hd_eff IS NULL THEN 'so_hd_chua_co'
               WHEN l.ma_chung_eff IS NULL THEN 'khong_ma_chung'
               WHEN c.ma_hd IS NULL THEN 'ngoai_hd'
               ELSE 'khop'
           END AS loai
    FROM l
    LEFT JOIN codes c ON c.ma_hd = l.ma_hd_eff AND c.ma_chung = l.ma_chung_eff
)
SELECT
    k.id, k.ngay_tai_lieu, k.so_tai_lieu, k.so_eo, k.so_hd, k.ma_hd AS ma_hd_hoa_don,
    k.ma_kh, k.ten_kh, k.nhom_san_pham, k.ma_chung, k.ma_vat_tu, k.san_pham, k.ten_vat_tu,
    k.don_vi, k.so_luong, k.tong_gia_ban, k.ten_nhan_vien,
    k.ma_hd_goc, k.ma_hd_eff, k.ma_chung_eff, k.dieu_chinh, k.loai,
    -- the group's keys, as invoice_adjustments takes them
    CASE k.loai WHEN 'so_hd_chua_co' THEN k.so_hd WHEN 'khong_so_hd' THEN k.ma_kh
                WHEN 'khop' THEN NULL ELSE k.ma_hd_eff END AS key1,
    CASE k.loai WHEN 'ngoai_hd' THEN k.ma_chung_eff WHEN 'khong_ma_chung' THEN COALESCE(k.san_pham, '')
                ELSE '' END AS key2,
    CASE k.loai
        WHEN 'khong_so_hd' THEN COALESCE(r_inv.action, r_kh.action)
        WHEN 'so_hd_chua_co' THEN r_so.action
        WHEN 'ngoai_hd' THEN r_code.action
        WHEN 'khong_ma_chung' THEN r_text.action
    END AS da_xu_ly
FROM k
LEFT JOIN a r_inv ON k.loai = 'khong_so_hd' AND r_inv.scope = 'invoice' AND r_inv.key1 = k.so_tai_lieu
                 AND r_inv.action IN ('ignore', 'pending_contract')
LEFT JOIN a r_kh ON k.loai = 'khong_so_hd' AND r_kh.scope = 'customer' AND r_kh.key1 = k.ma_kh
                AND r_kh.action IN ('ignore', 'pending_contract')
LEFT JOIN a r_so ON k.loai = 'so_hd_chua_co' AND r_so.scope = 'so_hd' AND r_so.key1 = k.so_hd
                AND r_so.action IN ('ignore', 'pending_contract')
LEFT JOIN a r_code ON k.loai = 'ngoai_hd' AND r_code.scope = 'contract_code' AND r_code.key1 = k.ma_hd_eff
                  AND r_code.key2 = k.ma_chung_eff AND r_code.action IN ('ignore', 'pending_contract')
LEFT JOIN a r_text ON k.loai = 'khong_ma_chung' AND r_text.scope = 'contract_text' AND r_text.key1 = k.ma_hd_eff
                  AND r_text.key2 = COALESCE(k.san_pham, '') AND r_text.action IN ('ignore', 'pending_contract');

-- ============================================================
-- 7. Groups of lines that count for no item, and the totals per category
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_outside_groups(p_loai text)
RETURNS TABLE(
    loai text, key1 text, key2 text,
    so_hd text, ma_hd text, ma_hd_hoa_don text, ma_kh text, ten_kh text,
    ma_chung text, san_pham text, nhom_san_pham text,
    so_dong bigint, so_hoa_don bigint, so_luong numeric, tong_gia_ban numeric,
    tu_ngay date, den_ngay date, so_hd_cua_kh bigint, so_sp_hd bigint
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
  SELECT e.loai, e.key1, e.key2,
         MIN(e.so_hd), MIN(e.ma_hd_eff), MIN(e.ma_hd_hoa_don), MIN(e.ma_kh), MIN(e.ten_kh),
         MIN(e.ma_chung_eff),
         -- the product sold most in the group
         (ARRAY_AGG(e.san_pham ORDER BY e.so_luong DESC NULLS LAST))[1],
         (ARRAY_AGG(e.nhom_san_pham ORDER BY e.so_luong DESC NULLS LAST))[1],
         COUNT(*), COUNT(DISTINCT e.so_tai_lieu), SUM(COALESCE(e.so_luong, 0)),
         SUM(COALESCE(e.tong_gia_ban, 0)), MIN(e.ngay_tai_lieu)::date, MAX(e.ngay_tai_lieu)::date,
         (SELECT COUNT(*) FROM app_contract.contract_contracts c WHERE c.ma_kh = MIN(e.ma_kh)),
         (SELECT COUNT(*) FROM app_contract.contract_items_all it WHERE it.ma_hd = MIN(e.ma_hd_eff))
  FROM app_contract.invoice_lines_eff e
  WHERE e.loai = p_loai AND e.da_xu_ly IS NULL AND e.key1 IS NOT NULL
  GROUP BY e.loai, e.key1, e.key2;
$$;

CREATE OR REPLACE FUNCTION public.fn_outside_summary()
RETURNS TABLE(loai text, so_nhom bigint, so_dong bigint, so_hoa_don bigint, tong_gia_ban numeric)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
  SELECT e.loai, COUNT(DISTINCT e.key1 || chr(31) || e.key2), COUNT(*), COUNT(DISTINCT e.so_tai_lieu),
         SUM(COALESCE(e.tong_gia_ban, 0))
  FROM app_contract.invoice_lines_eff e
  WHERE e.loai <> 'khop' AND e.da_xu_ly IS NULL
  GROUP BY 1;
$$;

REVOKE ALL ON app_contract.contract_items_all FROM PUBLIC, anon, authenticated;
REVOKE ALL ON app_contract.invoice_lines_adjusted FROM PUBLIC, anon, authenticated;
REVOKE ALL ON app_contract.invoice_lines_eff FROM PUBLIC, anon, authenticated;
GRANT SELECT ON app_contract.contract_items_all TO service_role;
GRANT SELECT ON app_contract.invoice_lines_adjusted TO service_role;
GRANT SELECT ON app_contract.invoice_lines_eff TO service_role;
REVOKE ALL ON FUNCTION public.fn_outside_groups(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_outside_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_outside_groups(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_outside_summary() TO service_role;
