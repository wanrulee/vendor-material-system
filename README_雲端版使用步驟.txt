廠商物料系統_雲端版 使用步驟

1. Supabase SQL Editor 先執行 supabase_history_fix.sql
   這是為了讓材料刪除後，修改歷史仍然保留。

2. 用瀏覽器打開 index.html
   登入你剛剛在 Supabase Authentication 建立的帳號。

3. 第一次登入後，到「資料工具」
   按「匯入目前 962 筆初始資料」。

4. 匯入完成後，材料主檔和廠商資料會改由 Supabase 同步。

5. 之後同事也要使用時
   到 Supabase Authentication 新增使用者，profiles 內 role 保持 member 即可。
   你是 admin，可以刪除；同事 member 只能新增、編輯，不能刪除。
