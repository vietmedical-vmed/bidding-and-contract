// Types and labels of the "Bán ngoài HĐ" tab: invoice lines that count for no contract item
// (contract-api outside-* actions, migration 022).

export type OutsideLoai = "ngoai_hd" | "so_hd_chua_co" | "khong_so_hd" | "khong_ma_chung";

export type OutsideAction = "add_item" | "to_item" | "to_contract" | "ignore" | "pending_contract";

export const OUTSIDE_CATEGORIES: {
  loai: OutsideLoai;
  label: string;
  unit: string;
  desc: string;
  col1: string;
  col2: string;
  actions: { action: OutsideAction; label: string; desc: string }[];
}[] = [
  {
    loai: "ngoai_hd",
    label: "Sản phẩm ngoài HĐ",
    unit: "nhóm",
    desc: "HĐ có trong danh sách, nhưng mã chung không có trong danh mục sản phẩm của HĐ.",
    col1: "Hợp đồng",
    col2: "Sản phẩm bán",
    actions: [
      { action: "add_item", label: "Bổ sung sản phẩm vào HĐ", desc: "Sản phẩm có trong HĐ gốc nhưng bị nhập thiếu. Thêm dòng sản phẩm với SL thầu và đơn giá." },
      { action: "to_item", label: "Tính vào sản phẩm có trong HĐ", desc: "Mã trên hóa đơn khác mã trong HĐ nhưng là cùng hàng (đổi mã, mã bộ, dòng IMPLANT)." },
      { action: "to_contract", label: "Chuyển sang hợp đồng khác", desc: "Hóa đơn ghi nhầm số HĐ. Tính cho một HĐ khác." },
      { action: "ignore", label: "Xác nhận bán ngoài HĐ", desc: "Bán đúng nhưng không theo HĐ này. Không tính vào Đã bán, ẩn khỏi danh sách." },
    ],
  },
  {
    loai: "so_hd_chua_co",
    label: "Số HĐ chưa có",
    unit: "số HĐ",
    desc: "Số HĐ trên hóa đơn không khớp HĐ nào: thường là phụ lục, hoặc HĐ chưa được nhập.",
    col1: "Số HĐ trên hóa đơn",
    col2: "Khách hàng",
    actions: [
      { action: "to_contract", label: "Gán cho hợp đồng có sẵn", desc: "Số HĐ này là phụ lục hoặc cách ghi khác của một HĐ trong danh sách. Mọi hóa đơn mang số này sẽ tính cho HĐ đó." },
      { action: "pending_contract", label: "Hợp đồng chưa được nhập", desc: "Ẩn khỏi danh sách cho tới khi HĐ được nhập. Hóa đơn tự khớp khi HĐ có trong danh sách." },
      { action: "ignore", label: "Xác nhận bán ngoài HĐ", desc: "Không tính vào HĐ nào, ẩn khỏi danh sách." },
    ],
  },
  {
    loai: "khong_so_hd",
    label: "Hóa đơn không ghi số HĐ",
    unit: "khách hàng",
    desc: "Hóa đơn để trống số HĐ: bán lẻ, khách tư, hoặc quên ghi số.",
    col1: "Khách hàng",
    col2: "Sản phẩm bán nhiều nhất",
    actions: [
      { action: "to_contract", label: "Gán hóa đơn cho hợp đồng", desc: "Tính các hóa đơn này cho một HĐ của khách hàng." },
      { action: "ignore", label: "Xác nhận bán không theo HĐ", desc: "Bán lẻ / khách tư. Không tính vào HĐ nào, ẩn khỏi danh sách." },
    ],
  },
  {
    loai: "khong_ma_chung",
    label: "Không có mã chung",
    unit: "nhóm",
    desc: "Dòng hóa đơn không có mã chung: dịch vụ, máy, hàng chưa khai báo mã.",
    col1: "Hợp đồng",
    col2: "Nội dung trên hóa đơn",
    actions: [
      { action: "to_item", label: "Tính vào sản phẩm có trong HĐ", desc: "Chọn dòng sản phẩm của HĐ mà hóa đơn này thuộc về." },
      { action: "ignore", label: "Không phải hàng theo HĐ", desc: "Dịch vụ, phí, máy… Không tính vào Đã bán, ẩn khỏi danh sách." },
    ],
  },
];

export const ACTION_LABEL: Record<OutsideAction, string> = {
  add_item: "Bổ sung sản phẩm vào HĐ",
  to_item: "Tính vào sản phẩm của HĐ",
  to_contract: "Gán cho hợp đồng",
  ignore: "Xác nhận ngoài HĐ",
  pending_contract: "Chờ nhập HĐ",
};

export type OutsideContract = {
  ma_hd: string;
  so_hd: string | null;
  ma_kh?: string | null;
  ten_kh?: string | null;
  /** The contract's own customer; ma_kh / ten_kh are its head office. */
  ma_kh_goc?: string | null;
  ten_kh_goc?: string | null;
  ngay_ky: string | null;
  thoi_han: string | null;
};

export type OutsideSummary = {
  categories: { loai: OutsideLoai; so_nhom: number; so_dong: number; so_hoa_don: number; tong_gia_ban: number }[];
  decided: { adjusted: number; ignored: number };
  last_invoice_date: string | null;
};

export type OutsideGroup = {
  loai: OutsideLoai;
  key1: string;
  key2: string;
  so_hd: string | null;
  ma_hd: string | null;
  ma_hd_hoa_don: string | null;
  ma_kh: string | null;
  ten_kh: string | null;
  ma_chung: string | null;
  san_pham: string | null;
  nhom_san_pham: string | null;
  so_dong: number;
  so_hoa_don: number;
  so_luong: number;
  tong_gia_ban: number;
  tu_ngay: string | null;
  den_ngay: string | null;
  so_sp_hd: number;
  contract: OutsideContract | null;
  hint: string;
};

export type OutsideGroups = { total: number; data: OutsideGroup[] };

export type OutsideLine = {
  id: number;
  ngay_tai_lieu: string | null;
  so_tai_lieu: string | null;
  so_eo: string | null;
  so_hd: string | null;
  ma_hd_hoa_don: string | null;
  ma_kh: string | null;
  ten_kh: string | null;
  ma_chung: string | null;
  ma_vat_tu: string | null;
  san_pham: string | null;
  ten_vat_tu: string | null;
  don_vi: string | null;
  so_luong: number | null;
  tong_gia_ban: number | null;
  ten_nhan_vien: string | null;
};

export type OutsideDetail = {
  lines: OutsideLine[];
  contract: OutsideContract | null;
  items: {
    id: number;
    ma_chung: string | null;
    ma_ncc: string | null;
    ten_hang_hoa: string | null;
    so_luong_hd: number | null;
    so_luong_con_lai: number | null;
    don_gia: number | null;
  }[];
  candidates: OutsideContract[];
};

export type Adjustment = {
  id: number;
  scope: "so_hd" | "customer" | "invoice" | "contract_code" | "contract_text";
  key1: string;
  key2: string;
  action: OutsideAction;
  target_ma_hd: string | null;
  target_ma_chung: string | null;
  target_ma_ncc: string | null;
  ten_hang_hoa: string | null;
  so_luong: number | null;
  don_gia: number | null;
  note: string | null;
  created_by: string;
  created_at: string;
  contract: OutsideContract | null;
  target_contract: OutsideContract | null;
  ten_kh: string | null;
};

/** 1.234.567.890 đ → "1,23 tỷ"; under a billion in millions. */
export function fmtShortMoney(n: number | null | undefined): string {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (a >= 1e9) return `${sign}${(a / 1e9).toLocaleString("vi-VN", { maximumFractionDigits: a >= 1e10 ? 1 : 2 })} tỷ`;
  if (a >= 1e6) return `${sign}${Math.round(a / 1e6).toLocaleString("vi-VN")} tr`;
  return `${sign}${Math.round(a).toLocaleString("vi-VN")} đ`;
}
