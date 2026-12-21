"use client";

import { Fragment, useMemo, useState } from "react";
import { Badge } from "@/components/contractUi";
import { ChevronRight, Receipt, Search } from "@/components/icons";
import { Modal } from "@/components/Modal";
import { fmtInt } from "@/lib/bids";
import { fmtDate, fmtMoney, type Contract, type ContractInvoices, type InvoiceLine } from "@/lib/contracts";
import { useApi } from "@/lib/useApi";

const OUT_OF_CONTRACT_HINT = "Mã chung không có trong danh mục sản phẩm của hợp đồng: không tính vào Đã bán";

type Invoice = {
  key: string;
  so_tai_lieu: string | null;
  ngay_tai_lieu: string | null;
  so_eo: string | null;
  ten_nhan_vien: string | null;
  lines: InvoiceLine[];
  so_luong: number;
  tong_gia_ban: number;
  outside: number;
};

/** Groups invoice lines by invoice number, keeping the API's order (newest first). */
function groupInvoices(lines: InvoiceLine[]): Invoice[] {
  const map = new Map<string, Invoice>();
  for (const l of lines) {
    const key = `${l.so_tai_lieu ?? ""}\u0000${l.ngay_tai_lieu ?? ""}`;
    let inv = map.get(key);
    if (!inv) {
      inv = {
        key,
        so_tai_lieu: l.so_tai_lieu,
        ngay_tai_lieu: l.ngay_tai_lieu,
        so_eo: l.so_eo,
        ten_nhan_vien: l.ten_nhan_vien,
        lines: [],
        so_luong: 0,
        tong_gia_ban: 0,
        outside: 0,
      };
      map.set(key, inv);
    }
    inv.lines.push(l);
    inv.so_luong += l.so_luong ?? 0;
    inv.tong_gia_ban += l.tong_gia_ban ?? 0;
    if (!l.in_contract) inv.outside++;
  }
  return [...map.values()];
}

function matches(inv: Invoice, words: string[]): boolean {
  const text = [
    inv.so_tai_lieu,
    inv.so_eo,
    inv.ten_nhan_vien,
    fmtDate(inv.ngay_tai_lieu),
    ...inv.lines.flatMap((l) => [l.ma_chung, l.ma_vat_tu, l.san_pham, l.ten_vat_tu]),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Invoices sold under a contract (matched by its số HĐ), each one expandable to its lines. */
export function ContractInvoicesModal({ contract, onClose }: { contract: Contract | null; onClose: () => void }) {
  return (
    <Modal
      open={!!contract}
      onClose={onClose}
      title={`Hóa đơn bán theo hợp đồng ${contract?.so_hd || contract?.ma_hd || ""}`}
      icon={<Receipt size={16} className="text-blue-600" />}
      width={1040}
    >
      {contract && <InvoicesBody key={contract.ma_hd} contract={contract} />}
    </Modal>
  );
}

function InvoicesBody({ contract }: { contract: Contract }) {
  const res = useApi<ContractInvoices>("contract-invoices", { ma_hd: contract.ma_hd }, "contract");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const invoices = useMemo(() => groupInvoices(res.data?.lines ?? []), [res.data]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? invoices.filter((inv) => matches(inv, words)) : invoices;

  const totalMoney = invoices.reduce((s, inv) => s + inv.tong_gia_ban, 0);
  const totalLines = res.data?.lines.length ?? 0;
  const outsideLines = invoices.reduce((s, inv) => s + inv.outside, 0);

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  if (!res.data) {
    return (
      <div className={`px-4 py-10 text-center text-[13px] ${res.error ? "text-red-600" : "text-slate-400"}`}>
        {res.error ? `Lỗi: ${res.error}` : "Đang tải hóa đơn…"}
      </div>
    );
  }
  if (!contract.so_hd) {
    return <div className="px-4 py-10 text-center text-[13px] text-slate-400">Hợp đồng chưa có số HĐ nên không đối chiếu được hóa đơn</div>;
  }

  const num = "px-2 py-1.5 text-right tabular-nums";
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-100 px-4 py-2.5 text-[13px]">
        <div className="min-w-0">
          <div className="line-clamp-1 text-slate-800" title={contract.ten_kh ?? ""}>
            {contract.ten_kh || "—"}
          </div>
          <div className="text-[11px] text-slate-400">
            {contract.ma_hd} · Ký {fmtDate(contract.ngay_ky)} · Hết hạn {fmtDate(contract.thoi_han)}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-4 text-slate-600">
          <span>
            <b className="text-slate-800">{fmtInt(invoices.length)}</b> hóa đơn
          </span>
          <span>
            <b className="text-slate-800">{fmtInt(totalLines)}</b> dòng
          </span>
          <span>
            Tổng tiền <b className="text-slate-800">{fmtMoney(totalMoney)}</b>
          </span>
        </div>
      </div>

      {outsideLines > 0 && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-[12px] text-amber-900">
          {fmtInt(outsideLines)} dòng có mã chung không thuộc sản phẩm của hợp đồng (đánh dấu <b>Ngoài HĐ</b>), nên không
          được tính vào số lượng Đã bán.
        </div>
      )}

      {invoices.length === 0 ? (
        <div className="px-4 py-10 text-center text-[13px] text-slate-400">Chưa có hóa đơn nào cho số HĐ {contract.so_hd}</div>
      ) : (
        <>
          <div className="px-4 py-2">
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Tìm số hóa đơn, số EO, mã / tên sản phẩm, nhân viên…"
                className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-[13px] outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>
          <div className="max-h-[60vh] overflow-y-auto border-t border-slate-100">
            <table className="w-full border-collapse text-[12px]">
              <thead className="sticky top-0 z-10 bg-slate-50">
                <tr className="text-[10px] uppercase tracking-wide text-slate-500">
                  <th className="w-7" />
                  <th className="px-2 py-1.5 text-left font-semibold">Ngày</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Số hóa đơn</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Số EO</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Nhân viên</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Số dòng</th>
                  <th className="px-2 py-1.5 text-right font-semibold">SL</th>
                  <th className="px-2 py-1.5 pr-4 text-right font-semibold">Thành tiền</th>
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center text-slate-400">
                      Không có hóa đơn nào khớp từ khóa
                    </td>
                  </tr>
                )}
                {shown.map((inv, i) => {
                  const isOpen = open.has(inv.key);
                  return (
                    <Fragment key={inv.key}>
                      <tr
                        onClick={() => toggle(inv.key)}
                        className={`cursor-pointer border-b border-slate-100 ${isOpen ? "bg-blue-50/60" : `${i % 2 ? "bg-slate-50/50" : "bg-white"} hover:bg-blue-50/40`}`}
                      >
                        <td className="py-1.5 pl-2 text-slate-400">
                          <ChevronRight size={13} className={`transition-transform ${isOpen ? "rotate-90" : ""}`} />
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5 tabular-nums text-slate-600">{fmtDate(inv.ngay_tai_lieu)}</td>
                        <td className="whitespace-nowrap px-2 py-1.5 font-medium text-slate-800">
                          {inv.so_tai_lieu || "—"}
                          {inv.outside > 0 && (
                            <span className="ml-1.5" title={OUT_OF_CONTRACT_HINT}>
                              <Badge tone="amber">{inv.outside} ngoài HĐ</Badge>
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">{inv.so_eo || "—"}</td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">{inv.ten_nhan_vien || "—"}</td>
                        <td className={`${num} text-slate-600`}>{fmtInt(inv.lines.length)}</td>
                        <td className={`${num} text-slate-700`}>{fmtInt(inv.so_luong)}</td>
                        <td className={`${num} whitespace-nowrap pr-4 font-medium text-slate-800`}>{fmtMoney(inv.tong_gia_ban)}</td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={8} className="border-b border-slate-200 bg-slate-50 px-3 py-2 pl-9">
                            <table className="w-full border-collapse overflow-hidden rounded-md border border-slate-200 bg-white text-[12px]">
                              <thead>
                                <tr className="border-b border-slate-100 text-[10px] uppercase tracking-wide text-slate-500">
                                  <th className="px-2 py-1 text-left font-semibold">Sản phẩm</th>
                                  <th className="px-2 py-1 text-left font-semibold">Vật tư</th>
                                  <th className="px-2 py-1 text-left font-semibold">ĐVT</th>
                                  <th className="px-2 py-1 text-right font-semibold">SL</th>
                                  <th className="px-2 py-1 text-right font-semibold">Thành tiền</th>
                                </tr>
                              </thead>
                              <tbody>
                                {inv.lines.map((l) => (
                                  <tr key={l.id} className={`align-top ${l.in_contract ? "" : "bg-amber-50/60"}`}>
                                    <td className="max-w-72 px-2 py-1">
                                      <div className="line-clamp-1 text-slate-800" title={l.san_pham ?? ""}>
                                        {l.san_pham || "—"}
                                      </div>
                                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                                        {l.ma_chung || "—"}
                                        {!l.in_contract && (
                                          <span title={OUT_OF_CONTRACT_HINT}>
                                            <Badge tone="amber">Ngoài HĐ</Badge>
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className="max-w-72 px-2 py-1">
                                      <div className="line-clamp-1 text-slate-700" title={l.ten_vat_tu ?? ""}>
                                        {l.ten_vat_tu || "—"}
                                      </div>
                                      <div className="text-[11px] text-slate-400">{l.ma_vat_tu || "—"}</div>
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-1 text-slate-600">{l.don_vi || "—"}</td>
                                    <td className="px-2 py-1 text-right tabular-nums text-slate-700">{fmtInt(l.so_luong ?? 0)}</td>
                                    <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums text-slate-700">
                                      {fmtMoney(l.tong_gia_ban)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 px-4 py-1.5 text-[11px] text-slate-400">
            {words.length ? `${fmtInt(shown.length)} / ${fmtInt(invoices.length)} hóa đơn` : `${fmtInt(invoices.length)} hóa đơn`} · Đối
            chiếu theo số HĐ {contract.so_hd}
          </div>
        </>
      )}
    </div>
  );
}
