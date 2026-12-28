-- Puts back fn_outside_groups as it ran before migration_024 (read from the database on 28/12/2026).
CREATE OR REPLACE FUNCTION public.fn_outside_groups(p_loai text)
 RETURNS TABLE(loai text, key1 text, key2 text, so_hd text, ma_hd text, ma_hd_hoa_don text, ma_kh text, ten_kh text, ma_chung text, san_pham text, nhom_san_pham text, so_dong bigint, so_hoa_don bigint, so_luong numeric, tong_gia_ban numeric, tu_ngay date, den_ngay date, so_hd_cua_kh bigint, so_sp_hd bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
$function$
;
