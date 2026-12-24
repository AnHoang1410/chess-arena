# Chess Arena

Ứng dụng cờ vua chạy ngay trên trình duyệt, không cần cài đặt React, Node.js hay chạy lệnh lập trình phức tạp. Toàn bộ giao diện viết bằng HTML, CSS và JavaScript thuần (ES Modules), kèm máy chủ nội bộ đa nền tảng tự gắn header cô lập nguồn chéo (`COOP/COEP`) để chạy được WebAssembly đa luồng.

**Tính năng chính**

- Chơi với AI (Stockfish 19 bản Lite/Full, đơn luồng hoặc đa luồng) hoặc Fairy-Stockfish NNUE WASM, cài đặt ngay trong ứng dụng qua **Settings → Engine Manager**; cũng hỗ trợ nhập tệp engine và tệp `.nnue` từ máy tính.
- Chơi 2 người trên cùng một máy, chế độ PC/Mobile/Auto, giao diện Sáng/Tối, xoay bàn cờ và quân cờ, vẽ mũi tên và tô sáng ô.
- Thư viện luật cờ ngoại tuyến riêng trong `vendor/chess.js` (nước đi hợp lệ, SAN/FEN, nhập thành, bắt tốt qua đường, phong cấp, chiếu hết, hòa cờ).
- Kiến trúc adapter mô-đun (`RuleAdapter` / `EngineAdapter` / `VariantRegistry`) sẵn sàng mở rộng thêm biến thể cờ mới, xem mục 5.

> Các tệp engine (`.wasm`, `.nnue`) không nằm trong kho này; ứng dụng tự tải chúng về thư mục `engines/` khi bạn nhấn **Install**, hoặc bạn nhập thủ công từ máy. Thư mục `engines/` đã được đưa vào `.gitignore` để tránh đẩy nhầm tệp engine dung lượng lớn lên GitHub.

## 1. Cách mở ứng dụng (1 chạm)

1. Tải kho này về máy: nhấn nút **Code** màu xanh lá trên GitHub rồi chọn **Download ZIP** và giải nén, hoặc sao chép kho bằng Git nếu bạn đã quen dùng Git.
2. Khởi chạy:
   - **Windows 10/11**: nhấp đúp tệp `start.bat`. Trình khởi chạy sẽ tự ưu tiên Python 3 (`server.py`), sau đó đến Node.js (`server.js`), và cuối cùng dùng Windows PowerShell có sẵn (`server.ps1`).
   - **macOS / Linux**: chạy `chmod +x start.command` một lần (nếu chưa cấp quyền thực thi), rồi nhấp đúp `start.command`.
3. Một cửa sổ dòng lệnh nhỏ sẽ bật lên và tự mở trình duyệt tại `http://localhost:8080` (hoặc cổng trống kế tiếp nếu `8080` đang bận). Giữ cửa sổ dòng lệnh này mở trong lúc chơi.

> Lưu ý: Không mở trực tiếp tệp `index.html` bằng giao thức `file://`, vì WebAssembly đa luồng (`SharedArrayBuffer`) bắt buộc cần máy chủ nội bộ gửi header `COOP/COEP`.

## 2. Cách cài Stockfish 19 và Fairy-Stockfish

1. Trong ứng dụng, nhấn nút **`Settings`** ở góc trên bên phải.
2. Chọn tab **`Engine Manager`**.
3. Nhấn **`Install`** ở engine bạn muốn tải (tải thẳng về thư mục `./engines/`, sau khi xong sẽ chơi ngoại tuyến 100%):
   - **Stockfish 19 Lite Single-Threaded / Multi-Threaded** (~1.7 MB): nhẹ, nhanh, khuyên dùng cho điện thoại hoặc máy ít RAM.
   - **Stockfish 19 Full Single-Threaded / Multi-Threaded** (~94.5 MB): sức mạnh đầy đủ của Stockfish 19, khuyên dùng trên PC.
   - **Fairy-Stockfish NNUE WASM** (~1.6 MB): hỗ trợ cờ truyền thống (`UCI_Variant = chess`) và sẵn sàng cho biến thể sau này. Có thêm nút **`Import .nnue File`** nếu bạn muốn nạp mạng `.nnue` tương thích.
4. Nếu nguồn mạng thay đổi hoặc bị chặn, dùng khung **`Import Local Engine Files`** để chọn trực tiếp bộ tệp `.js` và `.wasm` (kèm `.worker.js` nếu là Fairy-Stockfish) từ máy tính.

## 3. Cách kiểm thử cả hai chế độ PC và Mobile

1. Vào **`Settings`** -> tab **`Appearance & Input`**.
2. Tại mục **`Input & Layout Mode`**, chuyển giữa 3 lựa chọn:
   - **`Auto`**: tự phát hiện bằng CSS media query `(pointer: coarse) and (hover: none)`.
   - **`PC`**: bật kéo thả quân cờ, chuột phải vẽ mũi tên/tô sáng ô, và trong **`Local 2-Player`** cả bàn cờ tự lật theo lượt đi.
   - **`Mobile`**: tắt kéo thả (chỉ chạm chọn và chạm ô đích), nhấn giữ khoảng 375ms để rung nhẹ kèm vòng sáng và vẽ mũi tên, và trong **`Local 2-Player`** bàn cờ giữ cố định còn toàn bộ quân cờ tự xoay 180 độ khi đến lượt Đen (kèm modal phong cấp xoay theo lượt).

## 4. Phím tắt & thao tác trên bàn cờ

- **PC**: nhấn hoặc kéo thả quân cờ để đi; nhấn giữ chuột phải kéo để vẽ mũi tên (thả cùng ô để tô sáng, vẽ trùng để xóa); nhấn chuột trái để xóa mũi tên/tô sáng.
- **Mobile**: chạm chọn quân rồi chạm ô hợp lệ; nhấn giữ một ô ~375ms rồi kéo để vẽ mũi tên; chạm bình thường để xóa mũi tên.
- **Trong trận `vs AI`**: nhấn nút **`Match AI`** trên thanh trên cùng để đổi engine, `Threads`, `Hash`, `MultiPV`, `Skill Level`, `UCI_LimitStrength` / `UCI_Elo`, hoặc bật/tắt **`Engine Lines`** ngay giữa trận mà không mất ván cờ.

## 5. Cách thêm một biến thể cờ mới vào `./src/variants/`

Để mở rộng thêm một chế độ chơi mới trong tương lai (ví dụ cờ vua có năng lực anime với thanh mana, máu HP, thời gian hồi chiêu cooldown và hiệu ứng kỹ năng VFX), bạn chỉ cần tạo một thư mục con mới như `./src/variants/anime-chess/` chứa lớp kế thừa `RuleAdapter` (triển khai lại `id`, `metadata`, `boardConfig` theo kích thước bàn và bộ SVG quân cờ riêng, cùng các hook sẵn có như `getPieceAbilities`, `triggerAbility`, `getResources`, `getCooldowns`, `drainVfxEvents`), bổ sung một `EngineAdapter` tương ứng trong `./src/engines/` nếu biến thể cần AI riêng thay vì Stockfish/Fairy-Stockfish, sau đó đăng ký đối tượng biến thể đó vào `variantRegistry.registerVariant(...)` trong `./src/main.js` với `status: 'ready'`. Toàn bộ phần render bàn cờ, đổi giao diện Sáng/Tối, điều khiển PC/Mobile, xoay bàn cờ/quân cờ và lớp vẽ mũi tên SVG sẽ tự động tái sử dụng nguyên vẹn mà không cần sửa lõi ứng dụng.
