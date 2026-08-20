"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type StepState = "done" | "active" | "waiting";
type ConnectionState = "connecting" | "online" | "offline";

type OrderItem = {
  id: string;
  name: string;
  price: number;
  count: number;
};

type RemoteOrder = {
  id: string;
  items: OrderItem[];
  destination: string;
  note: string;
  total: number;
  status: string;
  statusMessage: string;
  createdAt: string;
  updatedAt: string;
};

const ORDER_API_BASE = "https://211.159.160.11:9090/rover-go-api";

const workflow = [
  { title: "用户需求解析", agent: "REQUEST AGENT", detail: "parse_order_intent" },
  { title: "任务规划与资源分配", agent: "MASTER AGENT", detail: "compose_delivery_plan" },
  { title: "进入装货位", agent: "DOG AGENT", detail: "plan_dock" },
  { title: "抓取与装载", agent: "ARM AGENT", detail: "plan_pick_and_load" },
  { title: "交接证据校验", agent: "VERIFIER AGENT", detail: "verify_handover" },
  { title: "执行配送", agent: "DOG AGENT", detail: "plan_navigation" },
  { title: "任务完成与归档", agent: "MASTER AGENT", detail: "complete_orchestration" },
];

const evidence = [
  "机器狗已停稳",
  "运动锁已开启",
  "商品识别正确",
  "货舱检测到商品",
  "机械臂回到安全位",
  "货舱门已锁定",
];

const WAITING_ORDER: RemoteOrder = {
  id: "ORDER-WAITING",
  items: [{ id: "drink", name: "瓶装饮料", price: 5, count: 1 }],
  destination: "等待云端新订单",
  note: "订单接入后将在这里显示原始指令",
  total: 5,
  status: "waiting",
  statusMessage: "等待云端订单",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

export default function Home() {
  const [now, setNow] = useState(new Date());
  const [activeStep, setActiveStep] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);
  const [currentOrder, setCurrentOrder] = useState<RemoteOrder | null>(null);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connecting");
  const [orderFlash, setOrderFlash] = useState(false);
  const lastOrderIdRef = useRef("");

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let flashTimer: number | undefined;

    const refreshLatestOrder = async () => {
      try {
        const response = await fetch(`${ORDER_API_BASE}/orders/latest?limit=1`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error(`order_api_${response.status}`);
        const payload = (await response.json()) as { orders?: RemoteOrder[] };
        if (cancelled) return;
        setConnectionState("online");
        const latest = payload.orders?.[0];
        if (!latest) return;
        setCurrentOrder(latest);
        if (latest.id !== lastOrderIdRef.current) {
          lastOrderIdRef.current = latest.id;
          setActiveStep(0);
          setAutoPlay(true);
          setOrderFlash(true);
          window.clearTimeout(flashTimer);
          flashTimer = window.setTimeout(() => setOrderFlash(false), 4200);
        }
      } catch {
        if (!cancelled) setConnectionState("offline");
      }
    };

    void refreshLatestOrder();
    const timer = window.setInterval(refreshLatestOrder, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(flashTimer);
    };
  }, []);

  useEffect(() => {
    if (!autoPlay) return;
    const timer = window.setInterval(() => {
      setActiveStep((step) => {
        if (step >= workflow.length - 1) {
          setAutoPlay(false);
          return step;
        }
        return step + 1;
      });
    }, 3600);
    return () => window.clearInterval(timer);
  }, [autoPlay]);

  const displayOrder = currentOrder ?? WAITING_ORDER;
  const itemSummary = displayOrder.items
    .map((item) => `${item.name} ×${item.count}`)
    .join("、");
  const primaryItem = displayOrder.items[0] ?? WAITING_ORDER.items[0];
  const productGlyph =
    primaryItem.id === "bread" ? "包" : primaryItem.id === "gum" ? "糖" : "饮";

  const stepState = (index: number): StepState =>
    index < activeStep ? "done" : index === activeStep ? "active" : "waiting";

  const evidenceCount = Math.min(
    evidence.length,
    activeStep < 3 ? 2 : activeStep === 3 ? 3 : activeStep === 4 ? 5 : 6,
  );

  const activeLabel = workflow[activeStep].title;
  const stepDetail = (index: number) => {
    if (index === 0) return `${itemSummary} → ${displayOrder.destination}`;
    if (index === 5) return `route_to_${displayOrder.destination}`;
    return workflow[index].detail;
  };
  const logs = useMemo(
    () => [
      ["ORD", `云端订单 ${displayOrder.id} 已接收`, "ORDER API"],
      ["REQ", `解析目标：${itemSummary} → ${displayOrder.destination}`, "MASTER"],
      ["DOG", activeStep >= 2 ? "机器狗未连接，路线任务已编排" : "等待 Agent 任务图", "DOG"],
      ["ARM", activeStep >= 3 ? `机械臂未连接，${primaryItem.name} 装载任务已编排` : "等待装载任务", "ARM"],
      ["VFY", activeStep >= 4 ? `交接证据 ${evidenceCount}/6 已确认` : "等待交接证据", "VERIFY"],
    ],
    [
      activeStep,
      displayOrder.destination,
      displayOrder.id,
      evidenceCount,
      itemSummary,
      primaryItem.name,
    ],
  );

  return (
    <main className="wallboard">
      {orderFlash && (
        <div className="order-received-alert" role="status" aria-live="polite">
          <span>NEW ORDER</span>
          <div>
            <strong>接收到新订单</strong>
            <small>{displayOrder.id} · {itemSummary}</small>
          </div>
          <b>AGENT ORCHESTRATION STARTED</b>
        </div>
      )}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">BE</div>
          <div>
            <h1>表达无界 <span>Beyond Expression</span></h1>
            <p>多机器人 Agent 智能配送系统</p>
          </div>
        </div>
        <div className="top-status">
          <StatusBadge
            icon={connectionState === "online" ? "●" : "○"}
            label={
              connectionState === "online"
                ? "订单云在线"
                : connectionState === "offline"
                  ? "订单云离线"
                  : "正在连接订单云"
            }
            tone={connectionState === "online" ? "green" : ""}
          />
          <StatusBadge icon="◇" label="硬件未连接" />
          <button
            className={`demo-control ${autoPlay ? "running" : ""}`}
            onClick={() => {
              if (autoPlay) {
                setAutoPlay(false);
                return;
              }
              setActiveStep(0);
              setAutoPlay(true);
            }}
            aria-label="启动或暂停 Agent 编排"
          >
            <span>{autoPlay ? "▶" : "Ⅱ"}</span>
            <div>
              <small>Agent 编排</small>
              <b>{autoPlay ? "执行中" : activeStep === workflow.length - 1 ? "已完成" : "已暂停"}</b>
            </div>
          </button>
          <div className="clock">
            <span>◷</span>
            <div>
              <strong>{now.toLocaleTimeString("zh-CN", { hour12: false })}</strong>
              <small>{now.toLocaleDateString("zh-CN").replaceAll("/", ".")}</small>
            </div>
          </div>
        </div>
      </header>

      <section className="dashboard-grid">
        <div className="left-column">
          <Panel
            title="当前订单"
            code={currentOrder ? `CLOUD / ${displayOrder.status.toUpperCase()}` : "ORDER / WAITING"}
            icon="▤"
            className="order-panel"
          >
            <div className="order-body">
              <div className="product-art" aria-label={primaryItem.name}>
                <div className={`product-pixel product-${primaryItem.id}`}>
                  <span>{productGlyph}</span>
                  <i />
                </div>
                <small>SKU / {primaryItem.id.toUpperCase()}</small>
              </div>
              <div className="order-info">
                <InfoRow icon="□" label="商品" value={itemSummary} />
                <InfoRow icon="◆" label="目的地" value={displayOrder.destination} accent />
                <InfoRow icon="▤" label="订单 ID" value={displayOrder.id} />
                <InfoRow
                  icon="◷"
                  label="云端状态"
                  value={displayOrder.statusMessage}
                  good
                />
              </div>
            </div>
            <div className="voice-order">
              <span>▮▮▮</span>
              <p>“{displayOrder.note || "等待用户指令"}”</p>
              <i>ORDER COMMAND</i>
            </div>
          </Panel>

          <Panel title="配送路线 / 地图" code="ROUTE PLAN" icon="⌖" className="map-panel">
            <div className="route-map">
              <div className="map-grid" />
              <div className="route route-a" />
              <div className="route route-b" />
              <MapPoint className="station" icon="◆" label="补给站" />
              <MapPoint className="pickup-a" icon="▼" label={currentOrder ? "目标点 A3" : "等待目标"} />
              <MapPoint className="pickup-b" icon="▼" label="B 取货点" />
              <div className="dog-position"><span>▰</span><b>DOG OFFLINE</b></div>
              <div className="map-coords">ROUTE READY / DEVICE OFFLINE</div>
            </div>
            <div className="map-legend">
              <span><i className="station-dot" /> 补给站</span>
              <span><i className="a-dot" /> A 取货点</span>
              <span><i className="b-dot" /> B 取货点</span>
              <span><i className="dog-dot" /> 机器狗未连接</span>
            </div>
          </Panel>
        </div>

        <Panel title="任务流程 / Agent 编排" code={`STEP ${activeStep + 1} / 7`} icon="⌘" className="workflow-panel">
          <div className="workflow-head">
            <div className="mission-index">
              <small>当前任务</small>
              <strong>{String(activeStep + 1).padStart(2, "0")}</strong>
            </div>
            <div className="mission-copy">
              <small>ACTIVE MISSION · {displayOrder.id}</small>
              <strong>{activeLabel}</strong>
              <div className="mission-progress">
                <i style={{ width: `${((activeStep + 1) / workflow.length) * 100}%` }} />
              </div>
            </div>
            <div className="mission-time">
              <small>ELAPSED</small>
              <strong>01:26</strong>
              <span>{autoPlay ? "编排执行中" : "编排已停止"}</span>
            </div>
          </div>
          <div className="agent-squad">
            <AgentChip icon="R" name="调度中枢" state={autoPlay ? "正在编排" : "等待订单"} tone="cyan" active={autoPlay} />
            <AgentChip icon="D" name="机器狗" state="未连接" tone="green" />
            <AgentChip icon="A" name="机械臂" state="未连接" tone="yellow" />
            <AgentChip icon="V" name="验证器" state={activeStep === 4 ? "验证中" : activeStep > 4 ? "已通过" : "待命"} tone="orange" active={activeStep === 4} />
          </div>
          <div className="workflow-list">
            {workflow.map((step, index) => {
              const state = stepState(index);
              return (
                <button
                  className={`workflow-step ${state}`}
                  key={step.title}
                  onClick={() => { setActiveStep(index); setAutoPlay(false); }}
                >
                  <div className="step-number">{String(index + 1).padStart(2, "0")}</div>
                  <div className="step-copy">
                    <strong>{step.title}</strong>
                    <small>{step.agent} · {stepDetail(index)}</small>
                  </div>
                  <div className="step-state">
                    <span>{state === "done" ? "✓" : state === "active" ? "▶" : "·"}</span>
                    <b>{state === "done" ? "已完成" : state === "active" ? "进行中" : "待执行"}</b>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="agent-message">
            <span>AGENT</span>
            <p>任务图已生成；机器狗与机械臂未连接，当前执行编排步骤：<b>{activeLabel}</b></p>
          </div>
        </Panel>

        <div className="right-column">
          <Panel title="Agent 节点状态" code="1 ONLINE / 2 OFFLINE" icon="▣" className="nodes-panel">
            <NodeCard
              icon="RDK"
              name="Agent 调度中枢"
              sub="ORCHESTRATION ENGINE"
              badge="在线"
              connected
              stats={[["订单连接", connectionState === "online" ? "ONLINE" : "RETRY"], ["流程", autoPlay ? "RUNNING" : "READY"], ["刷新", "2s"]]}
              progress={58}
            />
            <NodeCard
              icon="ARM"
              name="机械臂 Agent"
              sub="HARDWARE OFFLINE"
              badge="未连接"
              stats={[["连接状态", "OFFLINE"], ["任务", activeStep >= 3 ? "已编排" : "等待中"]]}
              progress={0}
            />
            <NodeCard
              icon="DOG"
              name="机器狗 Agent"
              sub="HARDWARE OFFLINE"
              badge="未连接"
              stats={[["连接状态", "OFFLINE"], ["运动输出", "DISABLED"], ["任务", activeStep >= 2 ? "已编排" : "等待中"]]}
              progress={0}
            />
          </Panel>

          <Panel title="交接证据" code={`${evidenceCount} / 6 VERIFIED`} icon="◇" className="evidence-panel">
            <div className="evidence-layout">
              <div className="evidence-list">
                {evidence.map((item, index) => (
                  <div className={index < evidenceCount ? "verified" : ""} key={item}>
                    <span>{index < evidenceCount ? "✓" : "○"}</span>
                    <p>{item}</p>
                  </div>
                ))}
              </div>
              <div className={`permit ${evidenceCount === 6 ? "issued" : ""}`}>
                <span>{evidenceCount === 6 ? "✓" : "▤"}</span>
                <small>DELIVERY PERMIT</small>
                <strong>配送许可</strong>
                <b>{evidenceCount === 6 ? "已生成" : "生成中"}</b>
              </div>
            </div>
          </Panel>
        </div>
      </section>

      <Panel title="Agent 决策日志" code="EVENT STREAM / LIVE" icon="_" className="logs-panel">
        <div className="logs-grid">
          {logs.map(([tag, text, source], index) => (
            <div className="log-row" key={tag}>
              <time>{new Date(now.getTime() - (logs.length - index) * 2300).toLocaleTimeString("zh-CN", { hour12: false })}</time>
              <span className={`log-tag tag-${tag.toLowerCase()}`}>{tag}</span>
              <p>{text}</p>
              <small>{source}</small>
            </div>
          ))}
          <div className="log-row current">
            <time>{now.toLocaleTimeString("zh-CN", { hour12: false })}</time>
            <span className="log-tag tag-live">LIVE</span>
            <p>{currentOrder ? `订单状态同步：${displayOrder.statusMessage}` : "等待云端订单；Agent 编排引擎已就绪"}</p>
            <small>ORDER SYNC</small>
          </div>
        </div>
      </Panel>

      <footer>
        <span>BEYOND EXPRESSION / WALLBOARD 01</span>
        <div><i /> ORDER CLOUD {connectionState.toUpperCase()} <i /> AGENT ORCHESTRATION <i /> HARDWARE OFFLINE</div>
        <span>WALLBOARD BUILD · 2026</span>
      </footer>
    </main>
  );
}

function Panel({
  title, code, icon, className = "", children,
}: {
  title: string;
  code: string;
  icon: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-title">
        <div><span>{icon}</span><h2>{title}</h2></div>
        <small>{code}</small>
      </div>
      <div className="panel-content">{children}</div>
    </section>
  );
}

function StatusBadge({ icon, label, tone = "" }: { icon: string; label: string; tone?: string }) {
  return <div className={`status-badge ${tone}`}><span>{icon}</span><strong>{label}</strong></div>;
}

function AgentChip({
  icon, name, state, tone, active = false,
}: {
  icon: string; name: string; state: string; tone: string; active?: boolean;
}) {
  return (
    <div className={`agent-chip ${tone} ${active ? "active" : ""}`}>
      <span>{icon}</span>
      <div><strong>{name}</strong><small>{state}</small></div>
      <i />
    </div>
  );
}

function InfoRow({
  icon, label, value, accent = false, good = false,
}: {
  icon: string; label: string; value: string; accent?: boolean; good?: boolean;
}) {
  return (
    <div className="info-row">
      <span>{icon}</span><small>{label}</small>
      <strong className={accent ? "accent" : good ? "good" : ""}>{value}</strong>
    </div>
  );
}

function MapPoint({ className, icon, label }: { className: string; icon: string; label: string }) {
  return <div className={`map-point ${className}`}><span>{icon}</span><b>{label}</b></div>;
}

function NodeCard({
  icon, name, sub, badge, connected = false, stats, progress,
}: {
  icon: string;
  name: string;
  sub: string;
  badge: string;
  connected?: boolean;
  stats: string[][];
  progress: number;
}) {
  return (
    <div className="node-card">
      <div className="node-icon">{icon}</div>
      <div className="node-main">
        <div className="node-name">
          <div><strong>{name}</strong><small>{sub}</small></div>
          <span className={connected ? "connected" : "offline"}><i /> {badge}</span>
        </div>
        <div className="node-stats">
          {stats.map(([label, value]) => <div key={label}><small>{label}</small><strong>{value}</strong></div>)}
        </div>
        <div className="node-progress"><i style={{ width: `${progress}%` }} /></div>
      </div>
    </div>
  );
}
