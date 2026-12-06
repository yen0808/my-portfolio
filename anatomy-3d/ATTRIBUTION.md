# 出處與授權

## 3D 模型

本頁的 `models/upper-limb.glb` 與 `models/upper-limb-lite.glb` 衍生自：

- **Open3DModel — Upper limb**（Version: July 2025）
  Open3D project, Jan Kooloos (RadboudUMC), Eungyeol Lee (LUMC) et al.
  授權：Creative Commons Attribution-ShareAlike（CC BY-SA）
  來源：https://anatomytool.org/open3dmodel ／ 線上檢視器 https://caskanatomy.info/open3dviewer/

本頁的 `models/trunk.glb`、`models/trunk-lite.glb` 與 `models/trunk-weights.bin` 衍生自：

- **Z-Anatomy — Models of human anatomy**（`Z-Anatomy.zip` 內的 `Startup.blend`）
  授權：Creative Commons Attribution-ShareAlike 4.0（CC BY-SA 4.0）
  來源：https://github.com/Z-Anatomy/Models-of-human-anatomy

Open3DModel 與 Z-Anatomy 皆以下列作品為基礎：

- **Z-Anatomy — The libre 3D atlas of anatomy**，CC BY-SA 4.0，https://github.com/Z-Anatomy
- **BodyParts3D**，© The Database Center for Life Science（DBCLS），https://dbarchive.biosciencedbc.jp/en/bodyparts3d/

## 本頁所做的修改

1. 只保留右上肢（肩帶、上臂、前臂、手與腕）的骨骼、關節軟骨、韌帶、關節囊、滑液囊、腱鞘與肌肉，以及作為參考的胸廓與脊柱骨骼；移除動脈、靜脈、神經、筋膜與標示用的覆蓋層。
2. 依「骨骼與關節軟骨／韌帶、關節囊與滑液囊／深層肌／淺層肌／軀幹骨」重新分組，並為每個結構加上教育部解剖學名詞的中文名稱。
3. 依上肢結構外形自動產生「皮膚外輪廓」網格（示意用，並非真實皮膚掃描）。
4. 加上 22 根骨頭的骨架（鎖骨、肩胛骨、肩、肘、前臂旋轉、腕、五指），並為每個頂點計算權重：肩帶附近的肌肉依解剖學起止點分配，讓肌肉在關節處平滑彎曲、跟著手臂伸展；另存每個肌肉頂點的肌腹位置與分段（斜方肌上中下、三角肌前中後、胸大肌鎖骨頭／胸骨頭）。
5. 以 meshopt 壓縮；手機版另外簡化面數並將貼圖縮為 512 px。

頭頸軀幹模型（Z-Anatomy）：

1. 只保留頭頸、軀幹與骨盆的骨骼（頭骨、牙齒、舌骨、喉軟骨、脊椎、肋骨、肋軟骨、胸骨、髖骨、薦骨、尾骨）、椎間盤與主要韌帶、頭頸軀幹的肌肉（含顏面肌、咀嚼肌、頸部肌群、背部固有肌、腹壁肌、肋間肌、橫膈、骨盆底肌），以及頭頸軀幹的體表區域；移除內臟、血管、神經、筋膜、眼外肌、舌與咽喉肌，以及上肢模型已有的肩帶肌（斜方肌、背闊肌、胸大肌、胸小肌、前鋸肌、菱形肌、提肩胛肌、鎖骨下肌）。
2. 依「骨骼與關節軟骨／韌帶、關節囊與椎間盤／深層肌／淺層肌／皮膚外輪廓」重新分組，並為每個結構加上教育部解剖學名詞的中文名稱；牙齒合併為上排、下排；體表區域合併為一個皮膚外輪廓。
3. 減面並重新計算法向量；肌肉依主軸產生貼圖座標（沿用上肢模型的肌肉紋理），另存每個頂點的肌腹位置。
4. 加上 9 根骨頭的骨架（骨盆、腰椎 2 段、胸椎 3 段、頸椎 2 段、頭），軸心在椎間盤中心；脊椎、頭骨、骨盆整塊跟著所屬骨頭，其餘結構依與各段骨頭的距離平滑分配權重。
5. 另外輸出一個 2 公分的權重網格，讓上肢模型中原本固定在軀幹上的肌肉端點（胸大肌、背闊肌、斜方肌等）改為跟著脊椎各段移動；左上肢在瀏覽器中由右上肢左右鏡像產生。
6. 以 meshopt 壓縮並量化；手機版另外簡化面數。

## 授權

依 CC BY-SA「相同方式分享」條款，上述經修改的模型檔以 **CC BY-SA 4.0** 釋出：
https://creativecommons.org/licenses/by-sa/4.0/

網頁程式碼（`index.html`、`app.js`、`layers.js` 等）不屬於模型衍生物，另依本專案的授權。

## 動作追蹤

- **MediaPipe Tasks Vision — Pose Landmarker 與 Hand Landmarker**（@mediapipe/tasks-vision 0.10.35 與對應模型），© Google，Apache License 2.0。
  於瀏覽器內執行，鏡頭影像不會上傳到任何伺服器。

## 動作與肌肉出力模型的參考資料

- 肩肱節律與肩胛 3D 運動：Ludewig PM et al., *J Bone Joint Surg Am* 2009（https://pmc.ncbi.nlm.nih.gov/articles/PMC2657311）；Scapulohumeral rhythm 上升／下降比值研究（https://pmc.ncbi.nlm.nih.gov/articles/PMC2841046）
- 斜方肌分段功能：StatPearls, Anatomy, Back, Trapezius（https://www.ncbi.nlm.nih.gov/books/NBK518994/）；斜方肌與前鋸肌力偶（https://pmc.ncbi.nlm.nih.gov/articles/6849087）
- 上肢肢段質量與質心位置（https://biomed.bas.bg/en/wp-content/uploads/2012/02/MassInertial.html）
- 脊椎各節的動作分配（屈伸以腰椎為主、旋轉以胸椎為主、寰樞關節約占頸部旋轉一半）與前彎時的腰骨盆節律：依一般教科書的節段活動度，以概略比例處理，屬教學示意

肌肉出力為依重力力矩與關節速度推估的教學示意，不是肌電圖量測。
