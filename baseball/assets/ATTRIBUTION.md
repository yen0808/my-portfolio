# 素材來源與授權

## 球員模型與貼圖（player.glb、body_*.jpg、body_n.jpg、head*.jpg）

改作自 Microsoft Rocketbox Avatar Library 的 Sports_Male_02（https://github.com/microsoft/Microsoft-Rocketbox），轉成 glTF、縮小貼圖，並把足球隊服重新上色成棒球制服、加上隊名與背號。原始授權如下：

```
MIT License

Copyright (c) 2020 Microsoft

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 草皮與紅土貼圖（grass*.jpg、clay*.jpg）

ambientCG（https://ambientcg.com）Grass001、Ground054，CC0 1.0 公眾領域。紅土貼圖由 Ground054 重新上色。

## 動作捕捉資料（mocap_pitch.json、mocap_swing.json）

改作自 CMU Graphics Lab Motion Capture Database（http://mocap.cs.cmu.edu/）subject 124 的 124_01（Baseball Pitch）與 124_07（Baseball Swing）：轉成 MediaPipe 格式的關節點、重新取樣成 60fps，並調整抬腿時的小腿角度、加上握棒位置與球棒方向。

> The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.

資料庫的使用條款：可自由使用，包括用在商業產品中；不可直接轉售原始資料。
