# Chia tiền chuyến đi (PWA)

Ghi chi tiêu nhóm khi đi công tác, chia đều (chọn được ai tham gia từng khoản) hoặc chia riêng số tiền
từng người, nhiều loại tiền với tỉ giá tự nhập, xem ai nợ ai, xuất file Excel.
Thanh toán giữa chuyến: ghi các lần chuyển tiền (`trip.payments`); khi mọi người hết nợ thì tự "chốt sổ" (tính lại từ dữ liệu
trong `checkpoints()`, không lưu riêng) và các khoản chi ghi trước đó được đánh dấu đã thanh toán (mờ trong app, nền xám trong Excel). Không cần mạng sau lần mở đầu tiên.
Dữ liệu chỉ nằm trong trình duyệt của từng máy (localStorage); dùng "Sao lưu / chuyển sang máy khác" để giữ an toàn.

Không có thư viện ngoài, không có bước build: chỉ là các file tĩnh.

| File | Vai trò |
|---|---|
| `index.html`, `style.css`, `app.js` | Giao diện (điều hướng bằng `#/…`, nút Back của Android dùng được) |
| `split.js` | Logic thuần: làm tròn, chia khoản chi, số dư, gợi ý chuyển tiền |
| `xlsx.js` | Tự tạo file `.xlsx` (XML + zip), sheet "Chi tiêu" và "Thanh toán" |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA: cài lên màn hình chính, chạy offline |

## Chạy thử trên máy

```powershell
npx --yes http-server . -p 8080 -c-1
```

Mở http://localhost:8080. Test logic: `node --test tests/`. Vẽ lại icon: `node tools/make-icons.mjs`.

## Đưa lên điện thoại

PWA cần được phục vụ qua **https**. Cách đơn giản nhất là đưa thư mục này lên GitHub Pages, Netlify hoặc Cloudflare Pages
(chỉ đưa code lên, dữ liệu chi tiêu vẫn nằm trong máy). Trên Android mở link bằng Chrome, chọn menu ⋮ → **Cài đặt ứng dụng**
(hoặc "Thêm vào màn hình chính"). Trên máy tính, Chrome/Edge có nút cài trên thanh địa chỉ.

**Khi sửa code:** tăng `VERSION` trong `sw.js`, nếu không máy đã cài vẫn dùng bản cũ trong cache.
