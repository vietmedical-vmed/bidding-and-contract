-- Migration 023: contracts of a branch are shown under its head office, as in sale-target
-- (Kế hoạch kinh doanh). The pairs are declared there, in app_sale.kh_tru_so (branch ma_kh_con,
-- head office ma_kh_cha, valid from tu_thang to den_thang); this app only reads them.
--
-- contract_contracts keeps the code and name written on the contract. contract_contracts_gop
-- returns the head office as ma_kh / ten_kh and the contract's own as ma_kh_goc / ten_kh_goc,
-- with the same rule as app_sale.v_hop_dong_dong: the pair whose months overlap the contract's
-- term, the latest start first. Public or private (loai_bv, is_bv_tu), region and quantities still
-- come from the contract itself; sales are matched on so_hd, so no number changes.
-- Invoices keep the branch code, so the groups and rules of "Bán ngoài HĐ" keep their keys; only
-- the contracts offered for a customer now include those of the whole hospital.

-- ============================================================
-- 1. Contracts under the head office
-- ============================================================
CREATE OR REPLACE VIEW app_contract.contract_contracts_gop AS
SELECT
    c.ma_hd, c.so_hd, c.nam, c.ngay_ky, c.thoi_han, c.khay, c.mien,
    COALESCE(g.ma_kh_cha, c.ma_kh) AS ma_kh,
    COALESCE(g.ten_kh_cha, c.ten_kh) AS ten_kh,
    c.ten_ps, c.ten_so, c.so_bao_gia, c.so_goi_thau, c.created_at, c.is_ngoai_khoa,
    c.ma_kh AS ma_kh_goc,
    c.ten_kh AS ten_kh_goc
FROM app_contract.contract_contracts c
LEFT JOIN LATERAL (
    SELECT g.ma_kh_cha, g.ten_kh_cha
    FROM app_sale.kh_tru_so g
    WHERE g.ma_kh_con = c.ma_kh
      AND (g.den_thang IS NULL OR g.den_thang >= to_char(c.ngay_ky, 'YYYY-MM'))
      AND (g.tu_thang IS NULL OR c.thoi_han IS NULL OR g.tu_thang <= to_char(c.thoi_han, 'YYYY-MM'))
    ORDER BY g.tu_thang DESC NULLS LAST
    LIMIT 1
) g ON true;

REVOKE ALL ON app_contract.contract_contracts_gop FROM PUBLIC, anon, authenticated;
GRANT SELECT ON app_contract.contract_contracts_gop TO service_role;

-- Head office of a customer code for invoices dated p_tu to p_den; the code itself without a pair.
CREATE OR REPLACE FUNCTION app_contract.fn_ma_kh_gop(p_ma_kh text, p_tu date, p_den date)
RETURNS text
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT g.ma_kh_cha
     FROM app_sale.kh_tru_so g
     WHERE g.ma_kh_con = p_ma_kh
       AND (g.den_thang IS NULL OR p_tu IS NULL OR g.den_thang >= to_char(p_tu, 'YYYY-MM'))
       AND (g.tu_thang IS NULL OR p_den IS NULL OR g.tu_thang <= to_char(p_den, 'YYYY-MM'))
     ORDER BY g.tu_thang DESC NULLS LAST
     LIMIT 1),
    p_ma_kh);
$$;

REVOKE ALL ON FUNCTION app_contract.fn_ma_kh_gop(text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_contract.fn_ma_kh_gop(text, date, date) TO service_role;

-- ============================================================
-- 2. Expiry view: as in migration 014, on contract_contracts_gop
-- ============================================================
-- New columns go last, so CREATE OR REPLACE keeps the grants.
CREATE OR REPLACE VIEW app_contract.contract_expiry_view AS
SELECT
    c.ma_hd,
    c.so_hd,
    c.ma_kh,
    c.ten_kh,
    c.mien,
    c.khay,
    c.ngay_ky,
    c.thoi_han,
    (c.thoi_han - CURRENT_DATE) AS days_remaining,
    c.ten_ps,
    c.ten_so,
    CASE
        WHEN (c.thoi_han - CURRENT_DATE) > 0 AND (c.thoi_han - CURRENT_DATE) <= 30 THEN 1
        WHEN (c.thoi_han - CURRENT_DATE) > 30 THEN 2
        ELSE 3
    END AS status_order,
    c.is_ngoai_khoa,
    CASE
        WHEN LOWER(kh.type_lvl2) = 'công' THEN 'Công'
        WHEN LOWER(kh.type_lvl2) = 'tư' THEN 'Tư'
        WHEN LOWER(kh.type_lvl1) LIKE '%công%' THEN 'Công'
        WHEN LOWER(kh.type_lvl1) LIKE '%tư%' THEN 'Tư'
    END AS loai_bv,
    c.ma_kh_goc,
    c.ten_kh_goc
FROM app_contract.contract_contracts_gop c
LEFT JOIN shared.dm_khach_hang kh ON kh.customer_id = c.ma_kh_goc
WHERE c.thoi_han IS NOT NULL;

-- ============================================================
-- 3. Items view: as in migration 022, on contract_contracts_gop
-- ============================================================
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
    END AS loai_bv,
    cc.ma_kh_goc,
    cc.ten_kh_goc
FROM items_alloc ig
JOIN app_contract.contract_contracts_gop cc ON cc.ma_hd = ig.ma_hd
LEFT JOIN shared.dm_khach_hang kh ON kh.customer_id = cc.ma_kh_goc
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
-- 4. "Bán ngoài HĐ" groups: count the contracts of the whole hospital (so_hd_cua_kh)
-- ============================================================
-- Otherwise as in migration 022.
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
         (SELECT COUNT(*) FROM app_contract.contract_contracts_gop c
          WHERE c.ma_kh = app_contract.fn_ma_kh_gop(MIN(e.ma_kh), MIN(e.ngay_tai_lieu)::date, MAX(e.ngay_tai_lieu)::date)),
         (SELECT COUNT(*) FROM app_contract.contract_items_all it WHERE it.ma_hd = MIN(e.ma_hd_eff))
  FROM app_contract.invoice_lines_eff e
  WHERE e.loai = p_loai AND e.da_xu_ly IS NULL AND e.key1 IS NOT NULL
  GROUP BY e.loai, e.key1, e.key2;
$$;
