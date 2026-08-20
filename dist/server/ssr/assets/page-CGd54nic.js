import { a as require_react, o as __toESM, t as require_jsx_runtime } from "../index.js";
//#region app/page.tsx
var import_react = /* @__PURE__ */ __toESM(require_react(), 1);
var import_jsx_runtime = require_jsx_runtime();
var ORDER_API_BASE = "https://211.159.160.11:9090/rover-go-api";
var workflow = [
	{
		title: "用户需求解析",
		agent: "REQUEST AGENT",
		detail: "parse_order_intent"
	},
	{
		title: "任务规划与资源分配",
		agent: "MASTER AGENT",
		detail: "compose_delivery_plan"
	},
	{
		title: "进入装货位",
		agent: "DOG AGENT",
		detail: "plan_dock"
	},
	{
		title: "抓取与装载",
		agent: "ARM AGENT",
		detail: "plan_pick_and_load"
	},
	{
		title: "交接证据校验",
		agent: "VERIFIER AGENT",
		detail: "verify_handover"
	},
	{
		title: "执行配送",
		agent: "DOG AGENT",
		detail: "plan_navigation"
	},
	{
		title: "任务完成与归档",
		agent: "MASTER AGENT",
		detail: "complete_orchestration"
	}
];
var evidence = [
	"机器狗已停稳",
	"运动锁已开启",
	"商品识别正确",
	"货舱检测到商品",
	"机械臂回到安全位",
	"货舱门已锁定"
];
var WAITING_ORDER = {
	id: "ORDER-WAITING",
	items: [{
		id: "drink",
		name: "瓶装饮料",
		price: 5,
		count: 1
	}],
	destination: "等待云端新订单",
	note: "订单接入后将在这里显示原始指令",
	total: 5,
	status: "waiting",
	statusMessage: "等待云端订单",
	createdAt: (/* @__PURE__ */ new Date(0)).toISOString(),
	updatedAt: (/* @__PURE__ */ new Date(0)).toISOString()
};
function Home() {
	const [now, setNow] = (0, import_react.useState)(/* @__PURE__ */ new Date());
	const [activeStep, setActiveStep] = (0, import_react.useState)(0);
	const [autoPlay, setAutoPlay] = (0, import_react.useState)(false);
	const [currentOrder, setCurrentOrder] = (0, import_react.useState)(null);
	const [connectionState, setConnectionState] = (0, import_react.useState)("connecting");
	const [orderFlash, setOrderFlash] = (0, import_react.useState)(false);
	const lastOrderIdRef = (0, import_react.useRef)("");
	(0, import_react.useEffect)(() => {
		const timer = window.setInterval(() => setNow(/* @__PURE__ */ new Date()), 1e3);
		return () => window.clearInterval(timer);
	}, []);
	(0, import_react.useEffect)(() => {
		let cancelled = false;
		let flashTimer;
		const refreshLatestOrder = async () => {
			try {
				const response = await fetch(`${ORDER_API_BASE}/orders/latest?limit=1`, { cache: "no-store" });
				if (!response.ok) throw new Error(`order_api_${response.status}`);
				const payload = await response.json();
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
		refreshLatestOrder();
		const timer = window.setInterval(refreshLatestOrder, 2e3);
		return () => {
			cancelled = true;
			window.clearInterval(timer);
			window.clearTimeout(flashTimer);
		};
	}, []);
	(0, import_react.useEffect)(() => {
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
	const itemSummary = displayOrder.items.map((item) => `${item.name} ×${item.count}`).join("、");
	const primaryItem = displayOrder.items[0] ?? WAITING_ORDER.items[0];
	const productGlyph = primaryItem.id === "bread" ? "包" : primaryItem.id === "gum" ? "糖" : "饮";
	const stepState = (index) => index < activeStep ? "done" : index === activeStep ? "active" : "waiting";
	const evidenceCount = Math.min(evidence.length, activeStep < 3 ? 2 : activeStep === 3 ? 3 : activeStep === 4 ? 5 : 6);
	const activeLabel = workflow[activeStep].title;
	const stepDetail = (index) => {
		if (index === 0) return `${itemSummary} → ${displayOrder.destination}`;
		if (index === 5) return `route_to_${displayOrder.destination}`;
		return workflow[index].detail;
	};
	const logs = (0, import_react.useMemo)(() => [
		[
			"ORD",
			`云端订单 ${displayOrder.id} 已接收`,
			"ORDER API"
		],
		[
			"REQ",
			`解析目标：${itemSummary} → ${displayOrder.destination}`,
			"MASTER"
		],
		[
			"DOG",
			activeStep >= 2 ? "机器狗未连接，路线任务已编排" : "等待 Agent 任务图",
			"DOG"
		],
		[
			"ARM",
			activeStep >= 3 ? `机械臂未连接，${primaryItem.name} 装载任务已编排` : "等待装载任务",
			"ARM"
		],
		[
			"VFY",
			activeStep >= 4 ? `交接证据 ${evidenceCount}/6 已确认` : "等待交接证据",
			"VERIFY"
		]
	], [
		activeStep,
		displayOrder.destination,
		displayOrder.id,
		evidenceCount,
		itemSummary,
		primaryItem.name
	]);
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("main", {
		className: "wallboard",
		children: [
			orderFlash && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
				className: "order-received-alert",
				role: "status",
				"aria-live": "polite",
				children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "NEW ORDER" }),
					/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: "接收到新订单" }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("small", { children: [
						displayOrder.id,
						" · ",
						itemSummary
					] })] }),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: "AGENT ORCHESTRATION STARTED" })
				]
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", {
				className: "topbar",
				children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "brand",
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
						className: "brand-mark",
						children: "BE"
					}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("h1", { children: ["表达无界 ", /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "Beyond Expression" })] }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: "多机器人 Agent 智能配送系统" })] })]
				}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "top-status",
					children: [
						/* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusBadge, {
							icon: connectionState === "online" ? "●" : "○",
							label: connectionState === "online" ? "订单云在线" : connectionState === "offline" ? "订单云离线" : "正在连接订单云",
							tone: connectionState === "online" ? "green" : ""
						}),
						/* @__PURE__ */ (0, import_jsx_runtime.jsx)(StatusBadge, {
							icon: "◇",
							label: "硬件未连接"
						}),
						/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", {
							className: `demo-control ${autoPlay ? "running" : ""}`,
							onClick: () => {
								if (autoPlay) {
									setAutoPlay(false);
									return;
								}
								setActiveStep(0);
								setAutoPlay(true);
							},
							"aria-label": "启动或暂停 Agent 编排",
							children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: autoPlay ? "▶" : "Ⅱ" }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: "Agent 编排" }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: autoPlay ? "执行中" : activeStep === workflow.length - 1 ? "已完成" : "已暂停" })] })]
						}),
						/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
							className: "clock",
							children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "◷" }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: now.toLocaleTimeString("zh-CN", { hour12: false }) }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: now.toLocaleDateString("zh-CN").replaceAll("/", ".") })] })]
						})
					]
				})]
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", {
				className: "dashboard-grid",
				children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
						className: "left-column",
						children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Panel, {
							title: "当前订单",
							code: currentOrder ? `CLOUD / ${displayOrder.status.toUpperCase()}` : "ORDER / WAITING",
							icon: "▤",
							className: "order-panel",
							children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "order-body",
								children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
									className: "product-art",
									"aria-label": primaryItem.name,
									children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
										className: `product-pixel product-${primaryItem.id}`,
										children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: productGlyph }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", {})]
									}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("small", { children: ["SKU / ", primaryItem.id.toUpperCase()] })]
								}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
									className: "order-info",
									children: [
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)(InfoRow, {
											icon: "□",
											label: "商品",
											value: itemSummary
										}),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)(InfoRow, {
											icon: "◆",
											label: "目的地",
											value: displayOrder.destination,
											accent: true
										}),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)(InfoRow, {
											icon: "▤",
											label: "订单 ID",
											value: displayOrder.id
										}),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)(InfoRow, {
											icon: "◷",
											label: "云端状态",
											value: displayOrder.statusMessage,
											good: true
										})
									]
								})]
							}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "voice-order",
								children: [
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "▮▮▮" }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { children: [
										"“",
										displayOrder.note || "等待用户指令",
										"”"
									] }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { children: "ORDER COMMAND" })
								]
							})]
						}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Panel, {
							title: "配送路线 / 地图",
							code: "ROUTE PLAN",
							icon: "⌖",
							className: "map-panel",
							children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "route-map",
								children: [
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "map-grid" }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "route route-a" }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "route route-b" }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(MapPoint, {
										className: "station",
										icon: "◆",
										label: "补给站"
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(MapPoint, {
										className: "pickup-a",
										icon: "▼",
										label: currentOrder ? "目标点 A3" : "等待目标"
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(MapPoint, {
										className: "pickup-b",
										icon: "▼",
										label: "B 取货点"
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
										className: "dog-position",
										children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "▰" }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: "DOG OFFLINE" })]
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
										className: "map-coords",
										children: "ROUTE READY / DEVICE OFFLINE"
									})
								]
							}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "map-legend",
								children: [
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "station-dot" }), " 补给站"] }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "a-dot" }), " A 取货点"] }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "b-dot" }), " B 取货点"] }),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "dog-dot" }), " 机器狗未连接"] })
								]
							})]
						})]
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Panel, {
						title: "任务流程 / Agent 编排",
						code: `STEP ${activeStep + 1} / 7`,
						icon: "⌘",
						className: "workflow-panel",
						children: [
							/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "workflow-head",
								children: [
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
										className: "mission-index",
										children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: "当前任务" }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: String(activeStep + 1).padStart(2, "0") })]
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
										className: "mission-copy",
										children: [
											/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("small", { children: ["ACTIVE MISSION · ", displayOrder.id] }),
											/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: activeLabel }),
											/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
												className: "mission-progress",
												children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { style: { width: `${(activeStep + 1) / workflow.length * 100}%` } })
											})
										]
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
										className: "mission-time",
										children: [
											/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: "ELAPSED" }),
											/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: "01:26" }),
											/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: autoPlay ? "编排执行中" : "编排已停止" })
										]
									})
								]
							}),
							/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "agent-squad",
								children: [
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(AgentChip, {
										icon: "R",
										name: "调度中枢",
										state: autoPlay ? "正在编排" : "等待订单",
										tone: "cyan",
										active: autoPlay
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(AgentChip, {
										icon: "D",
										name: "机器狗",
										state: "未连接",
										tone: "green"
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(AgentChip, {
										icon: "A",
										name: "机械臂",
										state: "未连接",
										tone: "yellow"
									}),
									/* @__PURE__ */ (0, import_jsx_runtime.jsx)(AgentChip, {
										icon: "V",
										name: "验证器",
										state: activeStep === 4 ? "验证中" : activeStep > 4 ? "已通过" : "待命",
										tone: "orange",
										active: activeStep === 4
									})
								]
							}),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
								className: "workflow-list",
								children: workflow.map((step, index) => {
									const state = stepState(index);
									return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", {
										className: `workflow-step ${state}`,
										onClick: () => {
											setActiveStep(index);
											setAutoPlay(false);
										},
										children: [
											/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
												className: "step-number",
												children: String(index + 1).padStart(2, "0")
											}),
											/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
												className: "step-copy",
												children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: step.title }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("small", { children: [
													step.agent,
													" · ",
													stepDetail(index)
												] })]
											}),
											/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
												className: "step-state",
												children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: state === "done" ? "✓" : state === "active" ? "▶" : "·" }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: state === "done" ? "已完成" : state === "active" ? "进行中" : "待执行" })]
											})
										]
									}, step.title);
								})
							}),
							/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "agent-message",
								children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "AGENT" }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { children: ["任务图已生成；机器狗与机械臂未连接，当前执行编排步骤：", /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: activeLabel })] })]
							})
						]
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
						className: "right-column",
						children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)(Panel, {
							title: "Agent 节点状态",
							code: "1 ONLINE / 2 OFFLINE",
							icon: "▣",
							className: "nodes-panel",
							children: [
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)(NodeCard, {
									icon: "RDK",
									name: "Agent 调度中枢",
									sub: "ORCHESTRATION ENGINE",
									badge: "在线",
									connected: true,
									stats: [
										["订单连接", connectionState === "online" ? "ONLINE" : "RETRY"],
										["流程", autoPlay ? "RUNNING" : "READY"],
										["刷新", "2s"]
									],
									progress: 58
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)(NodeCard, {
									icon: "ARM",
									name: "机械臂 Agent",
									sub: "HARDWARE OFFLINE",
									badge: "未连接",
									stats: [["连接状态", "OFFLINE"], ["任务", activeStep >= 3 ? "已编排" : "等待中"]],
									progress: 0
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)(NodeCard, {
									icon: "DOG",
									name: "机器狗 Agent",
									sub: "HARDWARE OFFLINE",
									badge: "未连接",
									stats: [
										["连接状态", "OFFLINE"],
										["运动输出", "DISABLED"],
										["任务", activeStep >= 2 ? "已编排" : "等待中"]
									],
									progress: 0
								})
							]
						}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Panel, {
							title: "交接证据",
							code: `${evidenceCount} / 6 VERIFIED`,
							icon: "◇",
							className: "evidence-panel",
							children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
								className: "evidence-layout",
								children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
									className: "evidence-list",
									children: evidence.map((item, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
										className: index < evidenceCount ? "verified" : "",
										children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: index < evidenceCount ? "✓" : "○" }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: item })]
									}, item))
								}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
									className: `permit ${evidenceCount === 6 ? "issued" : ""}`,
									children: [
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: evidenceCount === 6 ? "✓" : "▤" }),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: "DELIVERY PERMIT" }),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: "配送许可" }),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: evidenceCount === 6 ? "已生成" : "生成中" })
									]
								})]
							})
						})]
					})
				]
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Panel, {
				title: "Agent 决策日志",
				code: "EVENT STREAM / LIVE",
				icon: "_",
				className: "logs-panel",
				children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "logs-grid",
					children: [logs.map(([tag, text, source], index) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
						className: "log-row",
						children: [
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("time", { children: (/* @__PURE__ */ new Date(now.getTime() - (logs.length - index) * 2300)).toLocaleTimeString("zh-CN", { hour12: false }) }),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
								className: `log-tag tag-${tag.toLowerCase()}`,
								children: tag
							}),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: text }),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: source })
						]
					}, tag)), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
						className: "log-row current",
						children: [
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("time", { children: now.toLocaleTimeString("zh-CN", { hour12: false }) }),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
								className: "log-tag tag-live",
								children: "LIVE"
							}),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: currentOrder ? `订单状态同步：${displayOrder.statusMessage}` : "等待云端订单；Agent 编排引擎已就绪" }),
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: "ORDER SYNC" })
						]
					})]
				})
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("footer", { children: [
				/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "BEYOND EXPRESSION / WALLBOARD 01" }),
				/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", {}),
					" ORDER CLOUD ",
					connectionState.toUpperCase(),
					" ",
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", {}),
					" AGENT ORCHESTRATION ",
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", {}),
					" HARDWARE OFFLINE"
				] }),
				/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "WALLBOARD BUILD · 2026" })
			] })
		]
	});
}
function Panel({ title, code, icon, className = "", children }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", {
		className: `panel ${className}`,
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
			className: "panel-title",
			children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: icon }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: title })] }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: code })]
		}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
			className: "panel-content",
			children
		})]
	});
}
function StatusBadge({ icon, label, tone = "" }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: `status-badge ${tone}`,
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: icon }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: label })]
	});
}
function AgentChip({ icon, name, state, tone, active = false }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: `agent-chip ${tone} ${active ? "active" : ""}`,
		children: [
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: icon }),
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: name }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: state })] }),
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", {})
		]
	});
}
function InfoRow({ icon, label, value, accent = false, good = false }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: "info-row",
		children: [
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: icon }),
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: label }),
			/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", {
				className: accent ? "accent" : good ? "good" : "",
				children: value
			})
		]
	});
}
function MapPoint({ className, icon, label }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: `map-point ${className}`,
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: icon }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: label })]
	});
}
function NodeCard({ icon, name, sub, badge, connected = false, stats, progress }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: "node-card",
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
			className: "node-icon",
			children: icon
		}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
			className: "node-main",
			children: [
				/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "node-name",
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: name }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: sub })] }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", {
						className: connected ? "connected" : "offline",
						children: [
							/* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", {}),
							" ",
							badge
						]
					})]
				}),
				/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
					className: "node-stats",
					children: stats.map(([label, value]) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("small", { children: label }), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: value })] }, label))
				}),
				/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
					className: "node-progress",
					children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { style: { width: `${progress}%` } })
				})
			]
		})]
	});
}
//#endregion
export { Home as default };
