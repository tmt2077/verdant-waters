# 青涧与雾栖湖

用完整分享链接打开网页，点左上角的场景名或按 **1 / 2** 切换。请使用支持 WebGPU 并已开启硬件加速的浏览器。首次进入会下载场景资源，远近不同的岩石和植被细节会陆续载入。

**青涧**　从溪谷逆流到瀑布，按 G 可以直接到潭边。靠近岩壁能看到落下的细流、抛起的水花和沿水面散开的白沫。潜到水下，可以从气泡之间仰望瀑布。

**雾栖湖**　从岸边驶向湖心的倒木，在水下绕过树根和沉木。水面上长按蓄力再松开可以打水漂。起始视角按竖幅构图校准，倒木、树木、水底和雾层随相机移动呈现不同的遮挡与倒影。

## 划船与钓鱼

1. 按 **B** 乘船，用 **W / S** 划行和后退，**A / D** 掌舵，**V** 切换船头和跟随视角。临近岸壁时可倒船再转向。
2. 按 **J** 开始钓鱼，拖动瞄准，用滚轮调整投点。按一次空格抛竿。也可以从自由视角直接开始钓鱼。
3. 浮漂下沉、出现提竿提示时再按一次空格，随后按住收线。张力过高时松开，让鱼跑一段，再继续收。
4. 抄网托起锦鲤后可以查看品种、长度和重量。点“放生”或按空格将鱼放归水中。**Esc** 可收竿或下船。

触屏上用左侧摇杆移动或掌舵，右手滑动环顾，按画面上的按钮抛竿、提竿和收线。水面反射和画质在说明面板里调整。较慢的设备可选择“流畅”并关闭混合光追。

| 自由探索 | 键鼠操作 |
| --- | --- |
| 环顾 | 按住鼠标拖动，双击锁定，Esc 退出 |
| 移动 | W A S D 或方向键，Ctrl 加速 |
| 上升 / 下潜 | 空格 / Shift 或 E / Q |
| 青涧变焦，雾栖湖前进或后退 | 鼠标滚轮 |
| 打水漂 | 在湖面上长按后松开，或按 Enter |
| 自动漫游 / 回到起点 | P / R |
| 青涧瀑布近景 | G |
| 隐藏界面 / 全屏 | H / F |
| 环境声 / 打开说明 | M / 斜杠键 |

可以在完整链接中 `#` 前添加 `?view=cascade`、`?view=lake` 或 `?view=lake&play=angling`，直接从瀑布、湖心倒木视角或船钓开始。所有入口都通向同一个网页。

## 实现与构建

两处关卡在 Unreal Engine 中组装，保存并重开核对实例位置后，由 WebGPU 绘制。页面共享 GPU 设备和通用资源。扫描网格按可见度和屏幕误差分块加载，未到达的精细层级用完整低模代替。船体倾斜、桨叶、鱼群、浮漂和鱼线的交互由本地实时计算。

- [水动力](src/hydro.js)使用固定时间步的浅水模型。瀑布叠加 [Houdini FLIP 和白水的离线采样](src/impact.js)，在浏览器中重建水帘、翻浪、飞沫与泡沫的运动。网页使用 WGSL 适配本地 Fluid Flux 材质参数，UE 插件和 Houdini 求解器均在离线制作阶段运行。
- [光照](src/suntrace.js)结合镜面反射、屏幕空间采样、世界空间场景网格和局部环境探针。混合光追通过 WebGPU 计算着色器运行，未调用 DXR 或硬件专用的光线追踪管线。
- [锦鲤骨骼](src/koi-rig.js)驱动脊柱、鳍、口部和鳃盖。体表的鳞片和水膜使用不同的法线和高光。网兜随鱼体动作形变，鱼网间的接触阴影跟随当前骨骼姿态。

在仓库根目录执行 `npm ci` 和 `npm run build` 重新构建单页。GitHub Pages 从 `main` 分支的 `docs` 目录发布。

场景数据以 AES-GCM 认证加密分块保存在 `docs/assets`。访问码在完整分享链接的片段里，持有完整链接的人可以在浏览器中解密资源。请勿把访问码、原始引擎素材或参考照片提交至仓库。

## 来源与许可

- 木材纹理采用 Poly Haven 的 [Weathered Brown Planks](https://polyhaven.com/a/weathered_brown_planks) 和 [Fine Grained Wood](https://polyhaven.com/a/fine_grained_wood)，按船板、桨柄和木架的纹理方向重排。
- 锦鲤形体参考 Yinan Chen 的 [Gfp-koi-carp](https://commons.wikimedia.org/wiki/File:Gfp-koi-carp.jpg)。游姿参考 The Nature Box 拍摄的 [Koi carp in a park](https://commons.wikimedia.org/wiki/File:Koi_carp_in_a_park.webm)，许可为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。从参考视频测量运动节奏并编制骨骼动画，网页不播放原视频。
- 矩阵库和网格解码器的许可分别见 [gl-matrix](src/gl-matrix-LICENSE.txt) 与 [meshoptimizer](src/meshopt-LICENSE.txt)。
