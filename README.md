# 表达无界 · Beyond Expression Wallboard

“表达无界”多机器人 Agent 智能配送系统的浅绿色像素风综合展示大屏。

## 展示内容

- 摄像头与手部关键点实时状态
- “想喝水 / 想吃饭”生活意图识别结果
- MediaPipe Hands 识别处理链路
- 手势特征与识别证据
- 屏幕、语音和 Go2 辅助反馈通道
- 本地隐私处理状态
- 实时事件日志
- Agent 编排自动执行与手动控制
- 每 2 秒读取腾讯云最新订单
- 新订单到达时自动显示商品、目的地、原始语音文字与订单状态
- 新订单到达后自动播放一次 Agent 规划、停靠、装载、验证和配送编排流程

当前只读取订单数据。机器狗与机械臂节点显示为未连接，
不会调用导航接口，也不会发送任何真实运动指令。

## 本地运行

项目要求 Node.js 22.13 或更新版本。

```bash
npm install
npm run dev
```

## 构建

```bash
npm run build
```

## 腾讯云部署

大屏使用独立的部署目录、进程和端口：

- 应用目录：`/opt/beyond-expression-wallboard`
- 内部服务：`127.0.0.1:3005`
- HTTPS 入口：`https://211.159.160.11:9090/wallboard/`
- systemd 服务：`beyond-expression-wallboard.service`

部署配置位于 `deploy/tencent/`。该服务只读取现有订单 API，不会修改或领取订单，
也不会调用真实机器人控制接口。
