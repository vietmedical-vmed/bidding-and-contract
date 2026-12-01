-- Migration 021: split a code's sales over the contract lines of that code in order.
-- contract_items_remaining_view keeps one row per code + name + unit price, and invoices are
-- matched on the code only (so_hd + ma_chung + ma_ncc, migration 020), not on the price. A code
-- bid at two prices therefore showed its whole sale on both rows (contract 16/VINAMED-BVHNVĐ/2024:
-- AR-1204AF-100 at 2 and at 2,065 both showed 2 sold). The rows stay as they are; the sale now
-- fills them in order of id: each row up to its quantity, the rest to the next row, and the last
-- row takes what is sold beyond the contract. contract-api splits the "Bán FYxx" columns the
-- same way, earliest fiscal year first.
-- Same columns, names and types as before, so CREATE OR REPLACE keeps the grants.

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
),
items_alloc AS (
    -- Order of the lines of one code: what earlier lines take before this one, and the last line.
    SELECT ig.*,
           COALESCE(SUM(GREATEST(ig.so_luong_hd, 0)) OVER (
               PARTITION BY ig.ma_hd, ig.ma_chung, ig.ma_ncc ORDER BY ig.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS hd_truoc,
           ig.id = MAX(ig.id) OVER (PARTITION BY ig.ma_hd, ig.ma_chung, ig.ma_ncc) AS la_dong_cuoi
    FROM items_grouped ig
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
            SELECT 1 FROM app_contract.contract_items o
            WHERE o.ma_hd = ig.ma_hd AND o.ma_chung = ig.ma_chung
              AND COALESCE(o.ma_ncc, '') <> COALESCE(ig.ma_ncc, ''))
        -- several variants: only lines whose article has this item's ma_ncc
        OR ig.ma_ncc = (
            SELECT CASE WHEN COUNT(DISTINCT dm.ma_ncc) = 1 THEN MIN(dm.ma_ncc) END
            FROM shared.dm_vat_tu dm
            WHERE dm.ma_bravo = inv.ma_vat_tu AND dm.ma_ncc IS NOT NULL)
      )
) st ON true
-- The code's sales fill its lines in order (by id): each line up to its quantity, the last
-- line also takes what is sold beyond the contract.
LEFT JOIN LATERAL (
    SELECT CASE
               WHEN ig.la_dong_cuoi THEN GREATEST(COALESCE(st.so_luong_ban, 0) - ig.hd_truoc, 0)
               ELSE LEAST(GREATEST(COALESCE(st.so_luong_ban, 0) - ig.hd_truoc, 0), GREATEST(ig.so_luong_hd, 0))
           END AS so_luong_ban
) al ON true;
