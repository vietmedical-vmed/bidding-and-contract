-- ============================================================
-- Contract expiry counts days from today in Vietnam, not in UTC
--
-- The database clock is UTC, so from midnight to 7 am in Vietnam CURRENT_DATE was
-- still yesterday: days_remaining was one day too high and a contract that ended
-- yesterday still showed as ending today. Same columns, same rows, same grants.
-- Safe to run more than once.
-- Roll back with migration_025_het_han_gio_viet_nam_ROLLBACK.sql.
-- ============================================================
CREATE OR REPLACE VIEW app_contract.contract_expiry_view AS
 SELECT c.ma_hd,
    c.so_hd,
    c.ma_kh,
    c.ten_kh,
    c.mien,
    c.khay,
    c.ngay_ky,
    c.thoi_han,
    (c.thoi_han - ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh'::text))::date) AS days_remaining,
    c.ten_ps,
    c.ten_so,
        CASE
            WHEN (((c.thoi_han - ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh'::text))::date) > 0) AND ((c.thoi_han - ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh'::text))::date) <= 30)) THEN 1
            WHEN ((c.thoi_han - ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh'::text))::date) > 30) THEN 2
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
