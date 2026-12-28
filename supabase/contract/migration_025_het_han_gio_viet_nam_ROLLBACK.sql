-- Undo migration_025: count days from today in UTC again.
CREATE OR REPLACE VIEW app_contract.contract_expiry_view AS
 SELECT c.ma_hd,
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
            WHEN (((c.thoi_han - CURRENT_DATE) > 0) AND ((c.thoi_han - CURRENT_DATE) <= 30)) THEN 1
            WHEN ((c.thoi_han - CURRENT_DATE) > 30) THEN 2
            ELSE 3
        END AS status_order,
    c.is_ngoai_khoa,
        CASE
            WHEN (lower(kh.type_lvl2) = 'công'::text) THEN 'Công'::text
            WHEN (lower(kh.type_lvl2) = 'tư'::text) THEN 'Tư'::text
            WHEN (lower(kh.type_lvl1) ~~ '%công%'::text) THEN 'Công'::text
            WHEN (lower(kh.type_lvl1) ~~ '%tư%'::text) THEN 'Tư'::text
            ELSE NULL::text
        END AS loai_bv,
    c.ma_kh_goc,
    c.ten_kh_goc
   FROM (app_contract.contract_contracts_gop c
     LEFT JOIN shared.dm_khach_hang kh ON ((kh.customer_id = c.ma_kh_goc)))
  WHERE (c.thoi_han IS NOT NULL);
