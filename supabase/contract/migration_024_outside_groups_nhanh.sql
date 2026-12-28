-- ============================================================
-- "Bán ngoài HĐ": count contracts and items once, not once per group
--
-- Before: fn_outside_groups counted the contracts of the hospital with a subquery
-- per group, and each one read every contract through contract_contracts_gop.
-- With 601 groups ('ngoai_hd') that took 7.0 s of 7.2 s, close to the 8 s limit
-- of the API, so the screen sometimes failed with error 500.
-- Now: both counts are grouped once and joined to the groups. Same columns, same rows.
--
-- Rows also get a fixed order: contract-api reads this function 1,000 rows at a time.
-- Roll back with migration_024_outside_groups_nhanh_ROLLBACK.sql.
-- ============================================================
CREATE OR REPLACE FUNCTION public.fn_outside_groups(p_loai text)
RETURNS TABLE(loai text, key1 text, key2 text, so_hd text, ma_hd text, ma_hd_hoa_don text, ma_kh text, ten_kh text, ma_chung text, san_pham text, nhom_san_pham text, so_dong bigint, so_hoa_don bigint, so_luong numeric, tong_gia_ban numeric, tu_ngay date, den_ngay date, so_hd_cua_kh bigint, so_sp_hd bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  WITH g AS MATERIALIZED (
    SELECT e.loai, e.key1, e.key2,
           MIN(e.so_hd) AS so_hd, MIN(e.ma_hd_eff) AS ma_hd, MIN(e.ma_hd_hoa_don) AS ma_hd_hoa_don,
           MIN(e.ma_kh) AS ma_kh, MIN(e.ten_kh) AS ten_kh, MIN(e.ma_chung_eff) AS ma_chung,
           -- the product sold most in the group
           (ARRAY_AGG(e.san_pham ORDER BY e.so_luong DESC NULLS LAST))[1] AS san_pham,
           (ARRAY_AGG(e.nhom_san_pham ORDER BY e.so_luong DESC NULLS LAST))[1] AS nhom_san_pham,
           COUNT(*) AS so_dong, COUNT(DISTINCT e.so_tai_lieu) AS so_hoa_don,
           SUM(COALESCE(e.so_luong, 0)) AS so_luong, SUM(COALESCE(e.tong_gia_ban, 0)) AS tong_gia_ban,
           MIN(e.ngay_tai_lieu)::date AS tu_ngay, MAX(e.ngay_tai_lieu)::date AS den_ngay
    FROM app_contract.invoice_lines_eff e
    WHERE e.loai = p_loai AND e.da_xu_ly IS NULL AND e.key1 IS NOT NULL
    GROUP BY e.loai, e.key1, e.key2
  ),
  -- the whole hospital: a branch counts under its head office
  g_kh AS MATERIALIZED (
    SELECT g.*, app_contract.fn_ma_kh_gop(g.ma_kh, g.tu_ngay, g.den_ngay) AS ma_kh_gop FROM g
  ),
  hd AS MATERIALIZED (
    SELECT c.ma_kh, COUNT(*) AS n FROM app_contract.contract_contracts_gop c GROUP BY c.ma_kh
  ),
  sp AS MATERIALIZED (
    SELECT it.ma_hd, COUNT(*) AS n FROM app_contract.contract_items_all it GROUP BY it.ma_hd
  )
  SELECT g.loai, g.key1, g.key2, g.so_hd, g.ma_hd, g.ma_hd_hoa_don, g.ma_kh, g.ten_kh, g.ma_chung,
         g.san_pham, g.nhom_san_pham, g.so_dong, g.so_hoa_don, g.so_luong, g.tong_gia_ban,
         g.tu_ngay, g.den_ngay, COALESCE(hd.n, 0), COALESCE(sp.n, 0)
  FROM g_kh g
  LEFT JOIN hd ON hd.ma_kh = g.ma_kh_gop
  LEFT JOIN sp ON sp.ma_hd = g.ma_hd
  ORDER BY g.key1, g.key2;
$$;

REVOKE ALL ON FUNCTION public.fn_outside_groups(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_outside_groups(text) TO service_role;
