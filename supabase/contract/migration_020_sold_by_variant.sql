-- Migration 020: attribute sales to the contract item's variant (ma_ncc), not only to its ma_chung.
-- A ma_chung can cover many variants: MC.AR.CT2.009 is the "Mũi khoan ngược" drill in sizes
-- AR-1204AF-70 ... AR-1204AF-100, and a contract lists each size as its own item. The sold
-- quantity was summed per (so_hd, ma_chung), so every size showed the sales of all sizes
-- (contract 16/VINAMED-BVHNVĐ/2024: each drill showed 1,182 sold).
-- An invoice line names the exact article in ma_vat_tu, which is shared.dm_vat_tu.ma_bravo, and
-- dm_vat_tu gives that article's ma_ncc. Rule per (contract, ma_chung):
--   * the contract has one ma_ncc (or none) for it: every invoice line of that ma_chung counts
--     for that item, as before;
--   * the contract has several: a line counts for the item whose ma_ncc is the line's article
--     ma_ncc. A line whose article has no ma_ncc, or a ma_ncc that is not in the contract,
--     counts for no item (1 unit out of 6,569 when this was written).
-- fn_sold_by_fy and fn_sold_by_fy_multi now return ma_ncc too, so their return type changes
-- and they are dropped and created again; contract-api keys the "Bán FYxx" numbers by it.

-- ============================================================
-- 1. Index for the per-item invoice lookups below
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_hdbvt_ct_so_hd_ma_chung
    ON app_contract.hoa_don_bovattu (so_hd, ma_chung);

-- ============================================================
-- 2. Invoice lines attributed to a contract item (read by the fiscal-year functions)
-- ============================================================
CREATE OR REPLACE VIEW app_contract.contract_sold_lines AS
WITH variants AS (
    SELECT ci.ma_hd, ci.ma_chung,
           COUNT(DISTINCT COALESCE(ci.ma_ncc, '')) AS n_ncc,
           MIN(ci.ma_ncc) AS only_ncc
    FROM app_contract.contract_items ci
    WHERE ci.ma_chung IS NOT NULL
    GROUP BY ci.ma_hd, ci.ma_chung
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
JOIN variants v ON v.ma_hd = cc.ma_hd AND v.ma_chung = inv.ma_chung;

REVOKE ALL ON app_contract.contract_sold_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON app_contract.contract_sold_lines TO service_role;

-- ============================================================
-- 3. Items view: sold quantity per variant
-- ============================================================
-- Same rule as contract_sold_lines, written as a per-item lookup: a join to an aggregate of
-- contract_sold_lines got a nested-loop plan that took seconds for the alert list.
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
    FROM app_contract.contract_items ci
    GROUP BY ci.ma_hd, ci.ma_chung, ci.ma_ncc, ci.ten_hang_hoa, ci.don_gia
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
    COALESCE(st.so_luong_ban, 0) AS so_luong_da_ban,
    CASE
        WHEN kh.type_lvl2 = 'Tư'
        THEN GREATEST(ig.so_luong_hd - COALESCE(st.so_luong_ban, 0), 0)
        ELSE ig.so_luong_hd - COALESCE(st.so_luong_ban, 0)
    END AS so_luong_con_lai,
    cc.is_ngoai_khoa,
    (kh.type_lvl2 = 'Tư') AS is_bv_tu,
    CASE
        WHEN LOWER(kh.type_lvl2) = 'công' THEN 'Công'
        WHEN LOWER(kh.type_lvl2) = 'tư' THEN 'Tư'
        WHEN LOWER(kh.type_lvl1) LIKE '%công%' THEN 'Công'
        WHEN LOWER(kh.type_lvl1) LIKE '%tư%' THEN 'Tư'
    END AS loai_bv
FROM items_grouped ig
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
            SELECT 1 FROM app_contract.contract_items o
            WHERE o.ma_hd = ig.ma_hd AND o.ma_chung = ig.ma_chung
              AND COALESCE(o.ma_ncc, '') <> COALESCE(ig.ma_ncc, ''))
        -- several variants: only lines whose article has this item's ma_ncc
        OR ig.ma_ncc = (
            SELECT CASE WHEN COUNT(DISTINCT dm.ma_ncc) = 1 THEN MIN(dm.ma_ncc) END
            FROM shared.dm_vat_tu dm
            WHERE dm.ma_bravo = inv.ma_vat_tu AND dm.ma_ncc IS NOT NULL)
      )
) st ON true;

-- ============================================================
-- 4. Sold per fiscal year (FY = April to March), per variant
-- ============================================================
DROP FUNCTION IF EXISTS public.fn_sold_by_fy(text);
CREATE FUNCTION public.fn_sold_by_fy(p_so_hd text)
RETURNS TABLE(ma_chung text, ma_ncc text, fy int, sold numeric)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
  SELECT sl.ma_chung::text,
         sl.ma_ncc::text,
         (CASE WHEN EXTRACT(MONTH FROM sl.ngay_tai_lieu) >= 4
               THEN EXTRACT(YEAR FROM sl.ngay_tai_lieu)
               ELSE EXTRACT(YEAR FROM sl.ngay_tai_lieu) - 1
          END)::int AS fy,
         SUM(sl.so_luong)::numeric AS sold
  FROM app_contract.contract_sold_lines sl
  WHERE sl.so_hd = p_so_hd
  GROUP BY 1, 2, 3;
$$;

DROP FUNCTION IF EXISTS public.fn_sold_by_fy_multi(text[]);
CREATE FUNCTION public.fn_sold_by_fy_multi(p_so_hd text[])
RETURNS TABLE(so_hd text, ma_chung text, ma_ncc text, fy int, sold numeric)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, extensions
AS $$
  SELECT sl.so_hd::text,
         sl.ma_chung::text,
         sl.ma_ncc::text,
         (CASE WHEN EXTRACT(MONTH FROM sl.ngay_tai_lieu) >= 4
               THEN EXTRACT(YEAR FROM sl.ngay_tai_lieu)
               ELSE EXTRACT(YEAR FROM sl.ngay_tai_lieu) - 1
          END)::int AS fy,
         SUM(sl.so_luong)::numeric AS sold
  FROM app_contract.contract_sold_lines sl
  WHERE sl.so_hd = ANY(p_so_hd)
  GROUP BY 1, 2, 3, 4
  ORDER BY 1, 2, 3, 4;
$$;

-- Same access as before: only the edge function (service_role) calls them.
REVOKE ALL ON FUNCTION public.fn_sold_by_fy(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_sold_by_fy_multi(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sold_by_fy(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_sold_by_fy_multi(text[]) TO service_role;
